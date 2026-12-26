import { Appearance, ColorSchemeName } from 'react-native';

import { HistoryItemKey } from '@/types/databaseTarget';
import watchLaterJSON from '@/types/watchLaterJSON';
import { DatabaseManager } from '@utils/DatabaseManager';
import {
  decryptEnvelope,
  encryptEnvelope,
  formatPairingCode,
  generatePairingCode,
  generateRoomCredentials,
  RoomCredentials,
  sha256Hex,
  unwrapRoomCredentials,
  wrapRoomCredentials,
} from './syncCrypto';
import {
  buildUseLocalOverridePayload,
  canonicalKeyFromHistoryStorageKey,
  canonicalMediaKey,
  countMeaningfulItems,
  createEmptySyncMeta,
  createEmptySyncPayload,
  DEFAULT_SYNC_SCOPES,
  historyStorageKeyFromItem,
  InitialSyncChoice,
  MAX_SEARCH_HISTORY,
  mergeSyncPayloads,
  normalizeHistoryFlags,
  normalizeSettingValue,
  normalizeWatchLaterFlags,
  sanitizeLocalHistoryItem,
  sanitizeLocalWatchLaterItem,
  SYNC_SETTING_KEYS,
  SyncConfig,
  SyncHistoryEntry,
  SyncMeta,
  SyncPayloadV1,
  SyncScopes,
  SyncSearchEntry,
  SyncSettingEntry,
  SyncSettingKey,
  SyncWatchLaterEntry,
  TOMBSTONE_TTL_MS,
  validateSyncPayload,
  validateSyncPayloadWithRepair,
} from './syncMerge';

export const DEFAULT_SYNC_BASE_URL = 'https://vortexbridge.pirles.my.id/api/sync';
export const SYNC_CONFIG_KEY = 'IGNORE_DEFAULT_DB_sync_config';
export const SYNC_META_KEY = 'IGNORE_DEFAULT_DB_sync_meta';

const FOREGROUND_COOLDOWN_MS = 45_000;
const MUTATION_DEBOUNCE_MS = 4_000;
const MAX_CONFLICT_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 15_000;

export type SyncStatus = 'unlinked' | 'idle' | 'syncing' | 'error';

export interface SyncStateSnapshot {
  status: SyncStatus;
  linked: boolean;
  lastSyncAt: number | null;
  lastRevision: number;
  autoSync: boolean;
  scopes: SyncScopes;
  dirty: boolean;
  errorMessage: string | null;
}

export interface SyncResultSummary {
  ok: boolean;
  upToDate?: boolean;
  reseeded?: boolean;
  historyCount?: number;
  watchLaterCount?: number;
  searchCount?: number;
  errorMessage?: string;
}

export interface HostPairingSession {
  code: string;
  formattedCode: string;
  pairingId: string;
  expiresAt: number;
}

export interface PairingConflictPreview {
  creds: RoomCredentials;
  remoteRevision: number;
  remotePayload: SyncPayloadV1;
  remoteRepaired?: boolean;
  localCounts: {
    historyCount: number;
    watchLaterCount: number;
    searchCount: number;
    total: number;
  };
  remoteCounts: {
    historyCount: number;
    watchLaterCount: number;
    searchCount: number;
    total: number;
  };
  serverTime: number;
}

export type PreviewPairingJoinResult =
  | { kind: 'auto_completed'; result: SyncResultSummary; mode: InitialSyncChoice }
  | { kind: 'conflict'; preview: PairingConflictPreview };

export interface SyncStorageTx {
  getRaw: (key: string) => Promise<string | null>;
  getAllKeys: () => Promise<string[]>;
  setBatch: (entries: Record<string, string>, deleteKeys?: string[]) => Promise<void>;
}

export interface SyncStorageAdapter extends SyncStorageTx {
  flush?: () => Promise<void>;
  runExclusive?: <T>(fn: (tx: SyncStorageTx) => Promise<T>) => Promise<T>;
  applyColorScheme?: (scheme: 'auto' | 'light' | 'dark') => void;
  invalidateHistoryCache?: (keys?: string[]) => void;
}

const defaultStorageAdapter: SyncStorageAdapter = {
  getRaw: key => DatabaseManager.getRaw(key),
  getAllKeys: () => DatabaseManager.getAllKeys(),
  setBatch: (entries, deleteKeys) => DatabaseManager.setBatch(entries, deleteKeys),
  flush: () => DatabaseManager.flush(),
  runExclusive: fn =>
    DatabaseManager.mutate(tx =>
      fn({
        getRaw: key => tx.getRaw(key),
        getAllKeys: () => tx.getAllKeys(),
        setBatch: (entries, deleteKeys) => tx.setBatch(entries, deleteKeys),
      }),
    ),
  applyColorScheme: scheme => {
    try {
      Appearance.setColorScheme(scheme === 'auto' ? 'unspecified' : (scheme as ColorSchemeName));
    } catch {}
  },
};

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

class SyncHttpError extends Error {
  status: number;
  code: string;
  body: Record<string, unknown>;

  constructor(status: number, code: string, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function mapFriendlyError(err: unknown): string {
  if (err instanceof SyncHttpError) {
    if (err.code === 'rate_limited') {
      const sec = typeof err.body.retryAfterSec === 'number' ? err.body.retryAfterSec : 60;
      return `Terlalu banyak percobaan. Coba lagi dalam ${sec} detik.`;
    }
    if (err.code === 'pairing_invalid_or_expired' || err.code === 'pairing_expired') {
      return 'Kode pairing tidak valid, sudah digunakan, atau kedaluwarsa.';
    }
    if (err.code === 'invalid_token') {
      return 'Kredensial sinkronisasi ditolak server.';
    }
    if (err.code === 'payload_too_large') {
      return 'Ukuran data terlalu besar untuk disinkronkan.';
    }
    return err.message || 'Permintaan sinkronisasi gagal.';
  }
  if (err instanceof Error) {
    const msg = err.message || '';
    if (msg.includes('Aborted') || msg.includes('abort')) {
      return 'Koneksi ke server sinkronisasi melebihi batas waktu.';
    }
    if (msg.includes('Network request failed') || msg.includes('fetch')) {
      return 'Tidak dapat terhubung ke server sinkronisasi. Periksa koneksi internet.';
    }
    return msg;
  }
  return 'Terjadi kesalahan saat menyinkronkan data.';
}

export class SyncServiceImpl {
  private baseUrl: string = DEFAULT_SYNC_BASE_URL;
  private storage: SyncStorageAdapter = defaultStorageAdapter;
  private config: SyncConfig | null = null;
  private meta: SyncMeta = createEmptySyncMeta();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private status: SyncStatus = 'unlinked';
  private errorMessage: string | null = null;
  private clockOffsetMs = 0;
  private inFlightSync: Promise<SyncResultSummary> | null = null;
  private lastForegroundCheckAt = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingHistoryUpdatedAt = new Map<string, number>();
  private mutationSeq = 0;
  private preInitDirty = false;
  private listeners = new Set<(snapshot: SyncStateSnapshot) => void>();
  private cacheInvalidator: ((keys?: string[]) => void) | null = null;

  configureForTest(options: { baseUrl?: string; storage?: SyncStorageAdapter }) {
    if (options.baseUrl) this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    if (options.storage) this.storage = options.storage;
    this.initialized = false;
    this.initPromise = null;
    this.config = null;
    this.meta = createEmptySyncMeta();
    this.status = 'unlinked';
    this.errorMessage = null;
    this.clockOffsetMs = 0;
    this.mutationSeq = 0;
    this.preInitDirty = false;
    this.pendingHistoryUpdatedAt.clear();
    this.clearDebounceTimer();
  }

  private runStorageExclusive<T>(fn: (tx: SyncStorageTx) => Promise<T>): Promise<T> {
    if (this.storage.runExclusive) {
      return this.storage.runExclusive(fn);
    }
    return fn(this.storage);
  }

  private bumpMutationSeq() {
    this.mutationSeq++;
    if (!this.initialized) {
      this.preInitDirty = true;
    }
  }

  registerHistoryCacheInvalidator(fn: (keys?: string[]) => void) {
    this.cacheInvalidator = fn;
  }

  subscribe(listener: (snapshot: SyncStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): SyncStateSnapshot {
    return {
      status: this.config ? this.status : 'unlinked',
      linked: Boolean(this.config),
      lastSyncAt: this.config?.lastSyncAt ?? null,
      lastRevision: this.config?.lastRevision ?? 0,
      autoSync: this.config?.autoSync ?? true,
      scopes: this.config ? { ...this.config.scopes } : { ...DEFAULT_SYNC_SCOPES },
      dirty: Boolean(this.config?.dirty || this.pendingHistoryUpdatedAt.size > 0),
      errorMessage: this.errorMessage,
    };
  }

  private emit() {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private nowServerMs(): number {
    return Date.now() + this.clockOffsetMs;
  }

  private updateClockOffset(serverTime: unknown) {
    if (typeof serverTime === 'number' && Number.isFinite(serverTime) && serverTime > 0) {
      this.clockOffsetMs = serverTime - Date.now();
      if (this.config) {
        this.config.clockOffsetMs = this.clockOffsetMs;
      }
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const [rawConfig, rawMeta] = await Promise.all([
        this.storage.getRaw(SYNC_CONFIG_KEY),
        this.storage.getRaw(SYNC_META_KEY),
      ]);
      const parsedConfig = parseJsonSafe<Partial<SyncConfig> | null>(rawConfig, null);
      if (
        parsedConfig &&
        typeof parsedConfig.roomId === 'string' &&
        typeof parsedConfig.writeToken === 'string' &&
        typeof parsedConfig.masterKey === 'string'
      ) {
        this.config = {
          roomId: parsedConfig.roomId,
          writeToken: parsedConfig.writeToken,
          masterKey: parsedConfig.masterKey,
          lastRevision:
            typeof parsedConfig.lastRevision === 'number' ? parsedConfig.lastRevision : 0,
          lastSyncAt: typeof parsedConfig.lastSyncAt === 'number' ? parsedConfig.lastSyncAt : null,
          autoSync: parsedConfig.autoSync !== false,
          scopes: {
            history: parsedConfig.scopes?.history !== false,
            watchLater: parsedConfig.scopes?.watchLater !== false,
            searchHistory: parsedConfig.scopes?.searchHistory !== false,
            settings: parsedConfig.scopes?.settings === true,
          },
          dirty: parsedConfig.dirty === true,
          clockOffsetMs:
            typeof parsedConfig.clockOffsetMs === 'number' ? parsedConfig.clockOffsetMs : 0,
        };
        this.clockOffsetMs = this.config.clockOffsetMs;
        this.status = 'idle';
      } else {
        this.config = null;
        this.status = 'unlinked';
      }

      const parsedMeta = parseJsonSafe<Partial<SyncMeta> | null>(rawMeta, null);
      const loadedMeta: SyncMeta = {
        ...createEmptySyncMeta(),
        ...(parsedMeta && typeof parsedMeta === 'object' ? parsedMeta : {}),
      };
      // Preserve mutations recorded before init() finished loading persisted sync metadata.
      const preInit = this.meta;
      const mergeMetaSection = (
        baseUpdated: Record<string, number>,
        baseTombstones: Record<string, number>,
        baseCleared: number,
        incUpdated: Record<string, number>,
        incTombstones: Record<string, number>,
        incCleared: number,
      ) => {
        const clearedAllAt = Math.max(baseCleared || 0, incCleared || 0);
        const updatedAt: Record<string, number> = { ...baseUpdated };
        const tombstones: Record<string, number> = { ...baseTombstones };
        for (const [k, ts] of Object.entries(incUpdated)) {
          updatedAt[k] = Math.max(updatedAt[k] ?? 0, ts);
          if ((tombstones[k] ?? 0) <= updatedAt[k]) delete tombstones[k];
        }
        for (const [k, ts] of Object.entries(incTombstones)) {
          tombstones[k] = Math.max(tombstones[k] ?? 0, ts);
          if ((updatedAt[k] ?? 0) <= tombstones[k]) delete updatedAt[k];
        }
        return { updatedAt, tombstones, clearedAllAt };
      };
      const mergedHist = mergeMetaSection(
        loadedMeta.historyUpdatedAt,
        loadedMeta.historyTombstones,
        loadedMeta.historyClearedAllAt,
        preInit.historyUpdatedAt,
        preInit.historyTombstones,
        preInit.historyClearedAllAt,
      );
      const mergedWl = mergeMetaSection(
        loadedMeta.watchLaterUpdatedAt,
        loadedMeta.watchLaterTombstones,
        loadedMeta.watchLaterClearedAllAt,
        preInit.watchLaterUpdatedAt,
        preInit.watchLaterTombstones,
        preInit.watchLaterClearedAllAt,
      );
      const mergedSearch = mergeMetaSection(
        loadedMeta.searchUpdatedAt,
        loadedMeta.searchTombstones,
        loadedMeta.searchClearedAllAt,
        preInit.searchUpdatedAt,
        preInit.searchTombstones,
        preInit.searchClearedAllAt,
      );
      const mergedSettings: Partial<Record<SyncSettingKey, number>> = {
        ...loadedMeta.settingsUpdatedAt,
      };
      for (const settingKey of SYNC_SETTING_KEYS) {
        const inc = preInit.settingsUpdatedAt[settingKey];
        if (typeof inc === 'number') {
          mergedSettings[settingKey] = Math.max(mergedSettings[settingKey] ?? 0, inc);
        }
      }
      this.meta = {
        historyUpdatedAt: mergedHist.updatedAt,
        historyTombstones: mergedHist.tombstones,
        historyClearedAllAt: mergedHist.clearedAllAt,
        watchLaterUpdatedAt: mergedWl.updatedAt,
        watchLaterTombstones: mergedWl.tombstones,
        watchLaterClearedAllAt: mergedWl.clearedAllAt,
        searchUpdatedAt: mergedSearch.updatedAt,
        searchTombstones: mergedSearch.tombstones,
        searchClearedAllAt: mergedSearch.clearedAllAt,
        settingsUpdatedAt: mergedSettings,
      };
      this.initialized = true;
      if (this.preInitDirty && this.config) {
        this.preInitDirty = false;
        this.config.dirty = true;
        this.persistState().catch(() => {});
        if (this.config.autoSync) {
          this.scheduleDebouncedSync();
        }
      }
      this.emit();
    })();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async persistState() {
    await this.runStorageExclusive(async tx => {
      const entries: Record<string, string> = {
        [SYNC_META_KEY]: JSON.stringify(this.meta),
      };
      const deletes: string[] = [];
      if (this.config) {
        entries[SYNC_CONFIG_KEY] = JSON.stringify(this.config);
      } else {
        deletes.push(SYNC_CONFIG_KEY);
      }
      await tx.setBatch(entries, deletes);
    });
  }

  private flushPendingHistoryTimestamps() {
    if (this.pendingHistoryUpdatedAt.size === 0) return false;
    for (const [key, ts] of this.pendingHistoryUpdatedAt.entries()) {
      this.meta.historyUpdatedAt[key] = Math.max(this.meta.historyUpdatedAt[key] ?? 0, ts);
      if ((this.meta.historyTombstones[key] ?? 0) <= this.meta.historyUpdatedAt[key]) {
        delete this.meta.historyTombstones[key];
      }
    }
    this.pendingHistoryUpdatedAt.clear();
    if (this.config) this.config.dirty = true;
    return true;
  }

  private clearDebounceTimer() {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private scheduleDebouncedSync() {
    this.clearDebounceTimer();
    if (!this.config || !this.config.autoSync) return;
    const timer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.config && this.config.autoSync) {
        this.syncNow().catch(() => {});
      }
    }, MUTATION_DEBOUNCE_MS);
    if (typeof (timer as unknown as { unref?: () => void })?.unref === 'function') {
      (timer as unknown as { unref: () => void }).unref();
    }
    this.debounceTimer = timer;
  }

  private markDirty(schedule = true) {
    if (!this.config) return;
    this.config.dirty = true;
    this.emit();
    if (schedule) {
      this.scheduleDebouncedSync();
    }
  }

  // Called by playback and list mutators so sync timestamps stay decoupled from UI display date.
  recordHistoryMutation(canonicalKey: string, isProgressOnly = false) {
    this.bumpMutationSeq();
    const ts = this.nowServerMs();
    if (isProgressOnly) {
      // Keep progress-only timestamps in memory during playback to avoid extra SQLite writes.
      this.pendingHistoryUpdatedAt.set(canonicalKey, ts);
      if (this.config) this.config.dirty = true;
      return;
    }
    this.pendingHistoryUpdatedAt.delete(canonicalKey);
    this.meta.historyUpdatedAt[canonicalKey] = ts;
    delete this.meta.historyTombstones[canonicalKey];
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  recordHistoryDeletion(canonicalKey: string) {
    this.bumpMutationSeq();
    const ts = this.nowServerMs();
    this.pendingHistoryUpdatedAt.delete(canonicalKey);
    delete this.meta.historyUpdatedAt[canonicalKey];
    this.meta.historyTombstones[canonicalKey] = ts;
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  recordHistoryClearAll() {
    this.bumpMutationSeq();
    const ts = this.nowServerMs();
    this.pendingHistoryUpdatedAt.clear();
    this.meta.historyClearedAllAt = Math.max(this.meta.historyClearedAllAt, ts);
    this.meta.historyUpdatedAt = {};
    this.meta.historyTombstones = {};
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  recordWatchLaterUpsert(item: {
    title: string;
    isComics?: boolean;
    isMovie?: boolean;
    isNovel?: boolean;
  }) {
    this.bumpMutationSeq();
    const key = canonicalMediaKey(item);
    const ts = this.nowServerMs();
    this.meta.watchLaterUpdatedAt[key] = ts;
    delete this.meta.watchLaterTombstones[key];
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  recordWatchLaterDeletion(item: {
    title: string;
    isComics?: boolean;
    isMovie?: boolean;
    isNovel?: boolean;
  }) {
    this.bumpMutationSeq();
    const key = canonicalMediaKey(item);
    const ts = this.nowServerMs();
    delete this.meta.watchLaterUpdatedAt[key];
    this.meta.watchLaterTombstones[key] = ts;
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  recordSearchUpsert(query: string) {
    const trimmed = query.trim();
    if (!trimmed) return;
    this.bumpMutationSeq();
    const ts = this.nowServerMs();
    this.meta.searchUpdatedAt[trimmed] = ts;
    delete this.meta.searchTombstones[trimmed];
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  recordSearchDeletion(query: string) {
    const trimmed = query.trim();
    if (!trimmed) return;
    this.bumpMutationSeq();
    const ts = this.nowServerMs();
    delete this.meta.searchUpdatedAt[trimmed];
    this.meta.searchTombstones[trimmed] = ts;
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  recordSearchClearAll() {
    this.bumpMutationSeq();
    const ts = this.nowServerMs();
    this.meta.searchClearedAllAt = Math.max(this.meta.searchClearedAllAt, ts);
    this.meta.searchUpdatedAt = {};
    this.meta.searchTombstones = {};
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  recordSettingChange(key: SyncSettingKey, _value: string) {
    this.bumpMutationSeq();
    const ts = this.nowServerMs();
    this.meta.settingsUpdatedAt[key] = ts;
    if (this.config && this.config.scopes.settings) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    } else if (this.config) {
      this.persistState().catch(() => {});
    }
  }

  onExternalDataImported() {
    this.bumpMutationSeq();
    if (this.config) {
      this.markDirty(true);
      this.persistState().catch(() => {});
    }
  }

  async onAppForeground(): Promise<void> {
    await this.init();
    if (!this.config || !this.config.autoSync) return;
    const now = Date.now();
    if (
      !this.config.dirty &&
      this.pendingHistoryUpdatedAt.size === 0 &&
      now - this.lastForegroundCheckAt < FOREGROUND_COOLDOWN_MS
    ) {
      return;
    }
    this.lastForegroundCheckAt = now;
    this.syncNow().catch(() => {});
  }

  async onAppBackground(): Promise<void> {
    await this.init();
    await this.storage.flush?.();
    const flushed = this.flushPendingHistoryTimestamps();
    if (flushed) {
      await this.persistState().catch(() => {});
    }
    if (!this.config) return;
    if (this.config.autoSync && (this.config.dirty || this.debounceTimer !== null)) {
      this.clearDebounceTimer();
      this.syncNow().catch(() => {});
    }
  }

  async onPlaybackExit(): Promise<void> {
    await this.init();
    await this.storage.flush?.();
    const flushed = this.flushPendingHistoryTimestamps();
    if (flushed) {
      await this.persistState().catch(() => {});
    }
    if (this.config && this.config.autoSync && this.config.dirty) {
      this.clearDebounceTimer();
      this.syncNow().catch(() => {});
    }
  }

  async updateAutoSync(autoSync: boolean): Promise<void> {
    await this.init();
    if (!this.config) return;
    this.config.autoSync = autoSync;
    if (!autoSync) {
      this.clearDebounceTimer();
    }
    await this.persistState();
    this.emit();
  }

  async updateScopes(patch: Partial<SyncScopes>): Promise<void> {
    await this.init();
    if (!this.config) return;
    this.config.scopes = {
      ...this.config.scopes,
      ...patch,
    };
    this.config.dirty = true;
    await this.persistState();
    this.emit();
    if (this.config.autoSync) {
      this.scheduleDebouncedSync();
    }
  }

  async unlink(): Promise<void> {
    await this.init();
    this.clearDebounceTimer();
    this.pendingHistoryUpdatedAt.clear();
    this.config = null;
    this.status = 'unlinked';
    this.errorMessage = null;
    await this.persistState();
    this.emit();
  }

  private async requestJson(
    path: string,
    options: { method?: string; token?: string; body?: Record<string, unknown> } = {},
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (options.token) headers['X-Sync-Token'] = options.token;
      if (options.body) headers['Content-Type'] = 'application/json';

      const res = await fetch(`${this.baseUrl}${path}`, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      const text = await res.text();
      let data: Record<string, unknown> = {};
      if (text) {
        try {
          data = JSON.parse(text) as Record<string, unknown>;
        } catch {
          throw new SyncHttpError(res.status, 'invalid_response', 'Respons server tidak valid.');
        }
      }
      this.updateClockOffset(data.serverTime);
      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  async buildLocalPayload(): Promise<SyncPayloadV1> {
    await this.storage.flush?.();
    return this.buildLocalPayloadFromTx(this.storage);
  }

  private async buildLocalPayloadFromTx(tx: SyncStorageTx): Promise<SyncPayloadV1> {
    this.flushPendingHistoryTimestamps();
    const now = this.nowServerMs();
    const payload = createEmptySyncPayload(now);
    const repairedEntries: Record<string, string> = {};
    const repairedHistoryKeys: string[] = [];

    const keyOrder = parseJsonSafe<HistoryItemKey[]>(
      await tx.getRaw('historyKeyCollectionsOrder'),
      [],
    );
    const seenHistoryKeys = new Set<string>();
    const historyItems: Record<string, SyncHistoryEntry> = {};

    const ingestHistoryRow = (storageKey: string, raw: string | null, allowOverwrite: boolean) => {
      if (!raw) return;
      const parsed = parseJsonSafe<Record<string, unknown> | null>(raw, null);
      if (!parsed || typeof parsed.title !== 'string' || !parsed.title.trim()) return;
      const inferredKey = canonicalMediaKey({
        title: parsed.title,
        isComics: parsed.isComics === true,
        isMovie: parsed.isMovie === true,
        isNovel: parsed.isNovel === true,
      });
      const metaTs = this.meta.historyUpdatedAt[inferredKey] ?? 0;
      const fallbackDate = metaTs > 0 ? metaTs : now;
      const sanitized = sanitizeLocalHistoryItem(parsed, fallbackDate);
      if (!sanitized) return;

      const normalized = sanitized.item;
      const cKey = canonicalMediaKey(normalized);
      if (!allowOverwrite && historyItems[cKey]) return;

      const updatedAt = Math.trunc(
        Math.max(this.meta.historyUpdatedAt[cKey] ?? 0, normalized.date || 0),
      );
      historyItems[cKey] = { item: normalized, updatedAt };
      this.meta.historyUpdatedAt[cKey] = updatedAt;

      if (sanitized.repaired) {
        repairedEntries[storageKey] = JSON.stringify(normalized);
        repairedHistoryKeys.push(storageKey);
      }
    };

    for (const storageKey of keyOrder) {
      if (seenHistoryKeys.has(storageKey)) continue;
      seenHistoryKeys.add(storageKey);
      ingestHistoryRow(storageKey, await tx.getRaw(storageKey), true);
    }

    // Include orphaned historyItem:* rows in case an older crash left keyOrder behind.
    const allKeys = await tx.getAllKeys();
    for (const storageKey of allKeys) {
      if (!storageKey.startsWith('historyItem:') || seenHistoryKeys.has(storageKey)) continue;
      ingestHistoryRow(storageKey, await tx.getRaw(storageKey), false);
    }

    const historyTombstones: Record<string, number> = {};
    for (const [k, ts] of Object.entries(this.meta.historyTombstones)) {
      if (ts > this.meta.historyClearedAllAt && now - ts <= TOMBSTONE_TTL_MS) {
        historyTombstones[k] = ts;
      }
    }
    payload.sections.history = {
      clearedAllAt: this.meta.historyClearedAllAt,
      items: historyItems,
      tombstones: historyTombstones,
    };

    const watchLaterRaw = parseJsonSafe<unknown[]>(await tx.getRaw('watchLater'), []);
    const wlItems: Record<string, SyncWatchLaterEntry> = {};
    const sanitizedWlList: watchLaterJSON[] = [];
    let watchLaterRepaired = false;
    for (const rawItem of watchLaterRaw) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        watchLaterRepaired = true;
        continue;
      }
      const rawObj = rawItem as Record<string, unknown>;
      if (typeof rawObj.title !== 'string' || !rawObj.title.trim()) {
        watchLaterRepaired = true;
        continue;
      }
      const inferredKey = canonicalMediaKey({
        title: rawObj.title,
        isComics: rawObj.isComics === true,
        isMovie: rawObj.isMovie === true,
        isNovel: rawObj.isNovel === true,
      });
      const metaTs = this.meta.watchLaterUpdatedAt[inferredKey] ?? 0;
      const sanitized = sanitizeLocalWatchLaterItem(rawObj, metaTs > 0 ? metaTs : now);
      if (!sanitized) {
        watchLaterRepaired = true;
        continue;
      }
      if (sanitized.repaired) watchLaterRepaired = true;
      sanitizedWlList.push(sanitized.item);

      const normalized = sanitized.item;
      const cKey = canonicalMediaKey(normalized);
      const updatedAt = Math.trunc(
        Math.max(this.meta.watchLaterUpdatedAt[cKey] ?? 0, normalized.date || 0),
      );
      if (!wlItems[cKey] || updatedAt >= wlItems[cKey].updatedAt) {
        wlItems[cKey] = { item: normalized, updatedAt };
        this.meta.watchLaterUpdatedAt[cKey] = updatedAt;
      }
    }
    if (watchLaterRepaired) {
      repairedEntries.watchLater = JSON.stringify(sanitizedWlList);
    }
    const wlTombstones: Record<string, number> = {};
    for (const [k, ts] of Object.entries(this.meta.watchLaterTombstones)) {
      if (ts > this.meta.watchLaterClearedAllAt && now - ts <= TOMBSTONE_TTL_MS) {
        wlTombstones[k] = ts;
      }
    }
    payload.sections.watchLater = {
      clearedAllAt: this.meta.watchLaterClearedAllAt,
      items: wlItems,
      tombstones: wlTombstones,
    };

    const searchRaw = parseJsonSafe<string[]>(await tx.getRaw('searchHistory'), []);
    const searchItems: Record<string, SyncSearchEntry> = {};
    searchRaw.forEach((rawQuery, idx) => {
      if (typeof rawQuery !== 'string') return;
      const trimmed = rawQuery.trim();
      if (!trimmed || searchItems[trimmed]) return;
      const existingTs = this.meta.searchUpdatedAt[trimmed] ?? 0;
      const fallbackTs = existingTs > 0 ? existingTs : Math.max(1, now - (idx + 1) * 1000);
      searchItems[trimmed] = { query: trimmed, updatedAt: Math.trunc(fallbackTs) };
      this.meta.searchUpdatedAt[trimmed] = Math.trunc(fallbackTs);
    });
    const searchTombstones: Record<string, number> = {};
    for (const [k, ts] of Object.entries(this.meta.searchTombstones)) {
      if (ts > this.meta.searchClearedAllAt && now - ts <= TOMBSTONE_TTL_MS) {
        searchTombstones[k] = ts;
      }
    }
    payload.sections.searchHistory = {
      clearedAllAt: this.meta.searchClearedAllAt,
      items: searchItems,
      tombstones: searchTombstones,
    };

    const settingValues: Partial<Record<SyncSettingKey, SyncSettingEntry>> = {};
    for (const settingKey of SYNC_SETTING_KEYS) {
      const rawVal = await tx.getRaw(settingKey);
      if (rawVal === null) continue;
      const ts = this.meta.settingsUpdatedAt[settingKey] ?? 0;
      settingValues[settingKey] = {
        value: normalizeSettingValue(settingKey, rawVal),
        updatedAt: Math.trunc(ts),
      };
    }
    payload.sections.settings = { values: settingValues };

    if (Object.keys(repairedEntries).length > 0) {
      await tx.setBatch(repairedEntries);
      if (this.config) {
        this.config.dirty = true;
      }
      if (repairedHistoryKeys.length > 0) {
        this.cacheInvalidator?.(repairedHistoryKeys);
        this.storage.invalidateHistoryCache?.(repairedHistoryKeys);
      }
    }

    return payload;
  }

  private async applyPayloadToLocal(
    incomingPayload: SyncPayloadV1,
    scopes: SyncScopes,
    expectedMutationSeq?: number,
  ): Promise<{ appliedPayload: SyncPayloadV1; hadConcurrentLocalMutations: boolean }> {
    let appliedPayload = incomingPayload;
    let hadConcurrentLocalMutations = false;
    const touchedHistoryKeys: string[] = [];

    await this.runStorageExclusive(async tx => {
      if (
        expectedMutationSeq !== undefined &&
        (this.mutationSeq !== expectedMutationSeq || this.pendingHistoryUpdatedAt.size > 0)
      ) {
        hadConcurrentLocalMutations = true;
        const latestLocal = await this.buildLocalPayloadFromTx(tx);
        appliedPayload = mergeSyncPayloads(
          latestLocal,
          incomingPayload,
          scopes,
          this.nowServerMs(),
        );
        if (this.config) {
          this.config.dirty = true;
        }
      }

      const payload = appliedPayload;
      const entries: Record<string, string> = {};
      const deleteKeys: string[] = [];

      if (scopes.history) {
        const existingAllKeys = await tx.getAllKeys();
        const existingHistoryKeys = existingAllKeys.filter(k => k.startsWith('historyItem:'));

        const sortedHistory = Object.entries(payload.sections.history.items)
          .map(([cKey, entry]) => ({
            cKey,
            storageKey: historyStorageKeyFromItem(entry.item),
            item: normalizeHistoryFlags(entry.item),
            updatedAt: entry.updatedAt,
          }))
          .sort((a, b) => (b.item.date || 0) - (a.item.date || 0));

        const nextStorageKeySet = new Set<string>();
        const nextOrder: HistoryItemKey[] = [];
        this.meta.historyUpdatedAt = {};
        this.meta.historyTombstones = { ...payload.sections.history.tombstones };
        this.meta.historyClearedAllAt = payload.sections.history.clearedAllAt;

        for (const row of sortedHistory) {
          const serialized = JSON.stringify(row.item);
          const existing = await tx.getRaw(row.storageKey);
          if (existing !== serialized) {
            entries[row.storageKey] = serialized;
            touchedHistoryKeys.push(row.storageKey);
          }
          nextOrder.push(row.storageKey);
          nextStorageKeySet.add(row.storageKey);
          this.meta.historyUpdatedAt[row.cKey] = row.updatedAt;
        }

        const nextOrderSerialized = JSON.stringify(nextOrder);
        const existingOrder = await tx.getRaw('historyKeyCollectionsOrder');
        if (existingOrder !== nextOrderSerialized) {
          entries.historyKeyCollectionsOrder = nextOrderSerialized;
        }

        for (const oldKey of existingHistoryKeys) {
          if (!nextStorageKeySet.has(oldKey)) {
            deleteKeys.push(oldKey);
            touchedHistoryKeys.push(oldKey);
          }
        }
      }

      if (scopes.watchLater) {
        const sortedWl = Object.entries(payload.sections.watchLater.items)
          .map(([cKey, entry]) => ({
            cKey,
            item: normalizeWatchLaterFlags(entry.item),
            updatedAt: entry.updatedAt,
          }))
          .sort((a, b) => (b.item.date || 0) - (a.item.date || 0));

        const nextWlSerialized = JSON.stringify(sortedWl.map(r => r.item));
        if ((await tx.getRaw('watchLater')) !== nextWlSerialized) {
          entries.watchLater = nextWlSerialized;
        }
        this.meta.watchLaterUpdatedAt = {};
        this.meta.watchLaterTombstones = { ...payload.sections.watchLater.tombstones };
        this.meta.watchLaterClearedAllAt = payload.sections.watchLater.clearedAllAt;
        for (const row of sortedWl) {
          this.meta.watchLaterUpdatedAt[row.cKey] = row.updatedAt;
        }
      }

      if (scopes.searchHistory) {
        const sortedSearch = Object.values(payload.sections.searchHistory.items)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, MAX_SEARCH_HISTORY);

        const nextSearchSerialized = JSON.stringify(sortedSearch.map(s => s.query));
        if ((await tx.getRaw('searchHistory')) !== nextSearchSerialized) {
          entries.searchHistory = nextSearchSerialized;
        }
        this.meta.searchUpdatedAt = {};
        this.meta.searchTombstones = { ...payload.sections.searchHistory.tombstones };
        this.meta.searchClearedAllAt = payload.sections.searchHistory.clearedAllAt;
        for (const entry of sortedSearch) {
          this.meta.searchUpdatedAt[entry.query] = entry.updatedAt;
        }
      }

      if (scopes.settings) {
        for (const key of SYNC_SETTING_KEYS) {
          const entry = payload.sections.settings.values[key];
          if (!entry) continue;
          const normalized = normalizeSettingValue(key, entry.value);
          if ((await tx.getRaw(key)) !== normalized) {
            entries[key] = normalized;
            if (key === 'colorScheme') {
              this.storage.applyColorScheme?.(normalized as 'auto' | 'light' | 'dark');
            }
          }
          this.meta.settingsUpdatedAt[key] = entry.updatedAt;
        }
      }

      const nextMetaSerialized = JSON.stringify(this.meta);
      if ((await tx.getRaw(SYNC_META_KEY)) !== nextMetaSerialized) {
        entries[SYNC_META_KEY] = nextMetaSerialized;
      }
      if (this.config) {
        const nextConfigSerialized = JSON.stringify(this.config);
        if ((await tx.getRaw(SYNC_CONFIG_KEY)) !== nextConfigSerialized) {
          entries[SYNC_CONFIG_KEY] = nextConfigSerialized;
        }
      }

      if (Object.keys(entries).length > 0 || deleteKeys.length > 0) {
        await tx.setBatch(entries, deleteKeys);
      }
    });

    if (touchedHistoryKeys.length > 0) {
      this.cacheInvalidator?.(touchedHistoryKeys);
      this.storage.invalidateHistoryCache?.(touchedHistoryKeys);
    }

    return { appliedPayload, hadConcurrentLocalMutations };
  }

  private encryptPayload(
    payload: SyncPayloadV1,
    creds: RoomCredentials,
  ): {
    ciphertext: string;
    payloadSha256: string;
  } {
    // Strictly validate outgoing payloads so corrupted items can never poison the sync room.
    const validated = validateSyncPayload(payload);
    const ciphertext = encryptEnvelope(JSON.stringify(validated), creds.masterKey, creds.roomId);
    return {
      ciphertext,
      payloadSha256: sha256Hex(ciphertext),
    };
  }

  private decryptPayloadWithRepair(
    ciphertext: string,
    creds: RoomCredentials,
  ): { payload: SyncPayloadV1; repaired: boolean } {
    const plaintext = decryptEnvelope(ciphertext, creds.masterKey, creds.roomId);
    const parsed = JSON.parse(plaintext) as unknown;
    return validateSyncPayloadWithRepair(parsed);
  }

  private async pushWithRetry(
    creds: RoomCredentials,
    initialBaseRevision: number,
    initialPayload: SyncPayloadV1,
    scopes: SyncScopes,
    { allowCreate = false }: { allowCreate?: boolean } = {},
  ): Promise<{ revision: number; payload: SyncPayloadV1; reseeded: boolean }> {
    let baseRevision = initialBaseRevision;
    let payloadToSend = initialPayload;
    let reseeded = false;

    for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
      const { ciphertext, payloadSha256 } = this.encryptPayload(payloadToSend, creds);
      const res = await this.requestJson(`/rooms/${creds.roomId}`, {
        method: 'PUT',
        token: creds.writeToken,
        body: {
          baseRevision,
          ciphertext,
          payloadSha256,
          allowCreate: attempt === 0 ? allowCreate : false,
        },
      });

      if (res.status === 200 || res.status === 201) {
        return {
          revision: Number(res.data.revision) || baseRevision + 1,
          payload: payloadToSend,
          reseeded: reseeded || (allowCreate && res.status === 201),
        };
      }

      if (res.status === 409 && typeof res.data.ciphertext === 'string') {
        const { payload: remotePayload } = this.decryptPayloadWithRepair(
          res.data.ciphertext,
          creds,
        );
        baseRevision = Number(res.data.revision) || baseRevision + 1;
        payloadToSend = mergeSyncPayloads(payloadToSend, remotePayload, scopes, this.nowServerMs());
        continue;
      }

      if (res.status === 404 && !reseeded) {
        reseeded = true;
        baseRevision = 0;
        const { ciphertext: reseedCt, payloadSha256: reseedHash } = this.encryptPayload(
          payloadToSend,
          creds,
        );
        const reseedRes = await this.requestJson(`/rooms/${creds.roomId}`, {
          method: 'PUT',
          token: creds.writeToken,
          body: {
            baseRevision: 0,
            ciphertext: reseedCt,
            payloadSha256: reseedHash,
            allowCreate: true,
          },
        });
        if (reseedRes.status === 200 || reseedRes.status === 201) {
          return {
            revision: Number(reseedRes.data.revision) || 1,
            payload: payloadToSend,
            reseeded: true,
          };
        }
        throw new SyncHttpError(
          reseedRes.status,
          String(reseedRes.data.error || 'reseed_failed'),
          'Gagal membuat ulang ruang sinkronisasi.',
          reseedRes.data,
        );
      }

      throw new SyncHttpError(
        res.status,
        String(res.data.error || 'push_failed'),
        'Gagal mengunggah data sinkronisasi.',
        res.data,
      );
    }

    throw new SyncHttpError(
      409,
      'conflict_retry_exhausted',
      'Konflik sinkronisasi berulang. Coba lagi.',
    );
  }

  async syncNow(): Promise<SyncResultSummary> {
    await this.init();
    if (!this.config) {
      return { ok: false, errorMessage: 'Perangkat belum tertaut ke ruang sinkronisasi.' };
    }
    if (this.inFlightSync) {
      return this.inFlightSync;
    }

    this.inFlightSync = this.performSync().finally(() => {
      this.inFlightSync = null;
    });
    return this.inFlightSync;
  }

  private async performSync(): Promise<SyncResultSummary> {
    const cfg = this.config;
    if (!cfg) {
      return { ok: false, errorMessage: 'Perangkat belum tertaut ke ruang sinkronisasi.' };
    }

    this.status = 'syncing';
    this.errorMessage = null;
    this.emit();

    try {
      const creds: RoomCredentials = {
        roomId: cfg.roomId,
        writeToken: cfg.writeToken,
        masterKey: cfg.masterKey,
      };
      await this.storage.flush?.();
      let seqSnapshot = this.mutationSeq;
      let hadDirtyChanges = cfg.dirty || this.pendingHistoryUpdatedAt.size > 0;
      let localPayload = await this.buildLocalPayload();
      if (cfg.dirty) {
        hadDirtyChanges = true;
      }

      const getRes = await this.requestJson(
        `/rooms/${cfg.roomId}?sinceRevision=${encodeURIComponent(String(cfg.lastRevision))}`,
        { token: cfg.writeToken },
      );

      if (this.mutationSeq !== seqSnapshot || this.pendingHistoryUpdatedAt.size > 0) {
        hadDirtyChanges = true;
      }

      // Room expired past retention TTL: reseed automatically with the same credentials.
      if (getRes.status === 404) {
        seqSnapshot = this.mutationSeq;
        localPayload = await this.buildLocalPayload();
        const pushed = await this.pushWithRetry(creds, 0, localPayload, cfg.scopes, {
          allowCreate: true,
        });
        const hasMoreLocal =
          this.mutationSeq !== seqSnapshot || this.pendingHistoryUpdatedAt.size > 0;
        cfg.lastRevision = pushed.revision;
        cfg.lastSyncAt = this.nowServerMs();
        cfg.dirty = hasMoreLocal;
        this.status = 'idle';
        await this.persistState();
        this.emit();
        if (hasMoreLocal && cfg.autoSync) {
          this.scheduleDebouncedSync();
        }
        const counts = countMeaningfulItems(pushed.payload);
        return { ok: true, reseeded: true, ...counts };
      }

      if (getRes.status !== 200) {
        throw new SyncHttpError(
          getRes.status,
          String(getRes.data.error || 'pull_failed'),
          'Gagal mengambil data sinkronisasi.',
          getRes.data,
        );
      }

      if (getRes.data.upToDate === true && !hadDirtyChanges) {
        // Skip persisting lastSyncAt on no-op checks to avoid unnecessary eMMC/UFS writes.
        cfg.lastSyncAt = this.nowServerMs();
        this.status = 'idle';
        this.emit();
        return { ok: true, upToDate: true, ...countMeaningfulItems(localPayload) };
      }

      let remoteRevision = Number(getRes.data.revision) || 0;
      let remoteRepaired = false;
      let mergedPayload: SyncPayloadV1;

      if (getRes.data.upToDate === true) {
        // Server matches our revision; fetch full ciphertext only if we have disabled scopes or want safe merge.
        const fullRes = await this.requestJson(`/rooms/${cfg.roomId}`, { token: cfg.writeToken });
        if (fullRes.status === 404) {
          seqSnapshot = this.mutationSeq;
          localPayload = await this.buildLocalPayload();
          const pushed = await this.pushWithRetry(creds, 0, localPayload, cfg.scopes, {
            allowCreate: true,
          });
          const hasMoreLocal =
            this.mutationSeq !== seqSnapshot || this.pendingHistoryUpdatedAt.size > 0;
          cfg.lastRevision = pushed.revision;
          cfg.lastSyncAt = this.nowServerMs();
          cfg.dirty = hasMoreLocal;
          this.status = 'idle';
          await this.persistState();
          this.emit();
          if (hasMoreLocal && cfg.autoSync) {
            this.scheduleDebouncedSync();
          }
          return { ok: true, reseeded: true, ...countMeaningfulItems(pushed.payload) };
        }
        if (fullRes.status !== 200 || typeof fullRes.data.ciphertext !== 'string') {
          throw new SyncHttpError(
            fullRes.status,
            String(fullRes.data.error || 'pull_failed'),
            'Gagal mengambil data terbaru dari server.',
            fullRes.data,
          );
        }
        remoteRevision = Number(fullRes.data.revision) || remoteRevision;
        const decrypted = this.decryptPayloadWithRepair(fullRes.data.ciphertext, creds);
        remoteRepaired = decrypted.repaired;
        // Re-snapshot local state after network I/O so concurrent edits are never dropped.
        seqSnapshot = this.mutationSeq;
        localPayload = await this.buildLocalPayload();
        mergedPayload = mergeSyncPayloads(
          localPayload,
          decrypted.payload,
          cfg.scopes,
          this.nowServerMs(),
        );
      } else {
        if (typeof getRes.data.ciphertext !== 'string') {
          throw new SyncHttpError(500, 'invalid_response', 'Data server tidak lengkap.');
        }
        const decrypted = this.decryptPayloadWithRepair(getRes.data.ciphertext, creds);
        remoteRepaired = decrypted.repaired;
        if (this.mutationSeq !== seqSnapshot || this.pendingHistoryUpdatedAt.size > 0) {
          hadDirtyChanges = true;
        }
        seqSnapshot = this.mutationSeq;
        localPayload = await this.buildLocalPayload();
        mergedPayload = mergeSyncPayloads(
          localPayload,
          decrypted.payload,
          cfg.scopes,
          this.nowServerMs(),
        );

        if (!hadDirtyChanges && !remoteRepaired) {
          cfg.lastRevision = remoteRevision;
          cfg.lastSyncAt = this.nowServerMs();
          cfg.dirty = false;
          const { appliedPayload, hadConcurrentLocalMutations } = await this.applyPayloadToLocal(
            mergedPayload,
            cfg.scopes,
            seqSnapshot,
          );
          const needsFollowUp =
            hadConcurrentLocalMutations ||
            this.mutationSeq !== seqSnapshot ||
            this.pendingHistoryUpdatedAt.size > 0;
          if (needsFollowUp) {
            cfg.dirty = true;
          }
          this.status = 'idle';
          this.emit();
          if (needsFollowUp && cfg.autoSync) {
            this.scheduleDebouncedSync();
          }
          return { ok: true, ...countMeaningfulItems(appliedPayload) };
        }
      }

      const pushed = await this.pushWithRetry(creds, remoteRevision, mergedPayload, cfg.scopes);
      cfg.lastRevision = pushed.revision;
      cfg.lastSyncAt = this.nowServerMs();
      cfg.dirty = false;
      const { appliedPayload, hadConcurrentLocalMutations } = await this.applyPayloadToLocal(
        pushed.payload,
        cfg.scopes,
        seqSnapshot,
      );
      const needsFollowUp =
        hadConcurrentLocalMutations ||
        this.mutationSeq !== seqSnapshot ||
        this.pendingHistoryUpdatedAt.size > 0;
      if (needsFollowUp) {
        cfg.dirty = true;
      }
      this.status = 'idle';
      this.emit();
      if (needsFollowUp && cfg.autoSync) {
        this.scheduleDebouncedSync();
      }
      return { ok: true, ...countMeaningfulItems(appliedPayload) };
    } catch (err) {
      this.status = 'error';
      this.errorMessage = mapFriendlyError(err);
      this.emit();
      return { ok: false, errorMessage: this.errorMessage };
    }
  }

  async createPairingSession(): Promise<HostPairingSession> {
    await this.init();
    this.errorMessage = null;

    if (!this.config) {
      const creds = generateRoomCredentials();
      const localPayload = await this.buildLocalPayload();
      const pushed = await this.pushWithRetry(creds, 0, localPayload, DEFAULT_SYNC_SCOPES, {
        allowCreate: true,
      });
      this.config = {
        roomId: creds.roomId,
        writeToken: creds.writeToken,
        masterKey: creds.masterKey,
        lastRevision: pushed.revision,
        lastSyncAt: this.nowServerMs(),
        autoSync: true,
        scopes: { ...DEFAULT_SYNC_SCOPES },
        dirty: false,
        clockOffsetMs: this.clockOffsetMs,
      };
      this.status = 'idle';
      await this.persistState();
      this.emit();
    } else {
      const syncResult = await this.syncNow();
      if (!syncResult.ok) {
        throw new Error(syncResult.errorMessage || 'Gagal menyiapkan ruang sinkronisasi.');
      }
    }

    const cfg = this.config;
    const code = generatePairingCode();
    const { pairingId, wrappedSecret } = wrapRoomCredentials(
      {
        roomId: cfg.roomId,
        writeToken: cfg.writeToken,
        masterKey: cfg.masterKey,
      },
      code,
    );

    const res = await this.requestJson('/pairings', {
      method: 'POST',
      token: cfg.writeToken,
      body: {
        pairingId,
        roomId: cfg.roomId,
        wrappedSecret,
      },
    });

    if (res.status !== 201) {
      const message = mapFriendlyError(
        new SyncHttpError(
          res.status,
          String(res.data.error || 'pairing_create_failed'),
          'Gagal membuat kode pairing.',
          res.data,
        ),
      );
      throw new Error(message);
    }

    return {
      code,
      formattedCode: formatPairingCode(code),
      pairingId,
      expiresAt: Number(res.data.expiresAt) || this.nowServerMs() + 5 * 60 * 1000,
    };
  }

  async pollPairingStatus(
    pairingId: string,
  ): Promise<{ status: 'pending' | 'claimed' | 'expired'; expiresAt?: number }> {
    await this.init();
    if (!this.config) return { status: 'expired' };
    const res = await this.requestJson(`/pairings/${pairingId}/status`, {
      token: this.config.writeToken,
    });
    if (res.status === 404) return { status: 'expired' };
    if (res.status !== 200) {
      throw new Error(
        mapFriendlyError(
          new SyncHttpError(
            res.status,
            String(res.data.error || 'status_failed'),
            'Gagal memeriksa status pairing.',
            res.data,
          ),
        ),
      );
    }
    if (res.data.claimed === true) {
      return { status: 'claimed' };
    }
    return { status: 'pending', expiresAt: Number(res.data.expiresAt) || undefined };
  }

  async cancelPairingSession(pairingId: string): Promise<void> {
    if (!this.config) return;
    try {
      await this.requestJson(`/pairings/${pairingId}`, {
        method: 'DELETE',
        token: this.config.writeToken,
      });
    } catch {}
  }

  async previewPairingJoin(rawCode: string): Promise<PreviewPairingJoinResult> {
    await this.init();
    this.status = 'syncing';
    this.errorMessage = null;
    this.emit();

    try {
      const normalized = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const pairingId = sha256Hex(`aniflix-sync-v1:pair-id:${normalized}`);
      if (normalized.length !== 8) {
        throw new Error('Kode pairing harus terdiri dari 8 karakter.');
      }

      const claimRes = await this.requestJson(`/pairings/${pairingId}/claim`, {
        method: 'POST',
      });
      if (claimRes.status !== 200 || typeof claimRes.data.wrappedSecret !== 'string') {
        throw new SyncHttpError(
          claimRes.status,
          String(claimRes.data.error || 'pairing_invalid_or_expired'),
          'Kode pairing tidak valid, sudah digunakan, atau kedaluwarsa.',
          claimRes.data,
        );
      }

      const creds = unwrapRoomCredentials(claimRes.data.wrappedSecret, normalized);
      const getRes = await this.requestJson(`/rooms/${creds.roomId}`, {
        token: creds.writeToken,
      });
      if (getRes.status !== 200 || typeof getRes.data.ciphertext !== 'string') {
        throw new SyncHttpError(
          getRes.status,
          String(getRes.data.error || 'pull_failed'),
          'Gagal mengunduh data dari ruang sinkronisasi.',
          getRes.data,
        );
      }

      const remoteRevision = Number(getRes.data.revision) || 1;
      const { payload: remotePayload, repaired: remoteRepaired } = this.decryptPayloadWithRepair(
        getRes.data.ciphertext,
        creds,
      );
      const localPayload = await this.buildLocalPayload();
      const localCounts = countMeaningfulItems(localPayload);
      const remoteCounts = countMeaningfulItems(remotePayload);

      const preview: PairingConflictPreview = {
        creds,
        remoteRevision,
        remotePayload,
        remoteRepaired,
        localCounts,
        remoteCounts,
        serverTime: this.nowServerMs(),
      };

      // Skip the conflict dialog whenever at least one side has no meaningful library items.
      if (localCounts.total === 0 && remoteCounts.total > 0) {
        const result = await this.completePairingJoin(preview, 'use_remote');
        return { kind: 'auto_completed', result, mode: 'use_remote' };
      }
      if (localCounts.total > 0 && remoteCounts.total === 0) {
        const result = await this.completePairingJoin(preview, 'use_local');
        return { kind: 'auto_completed', result, mode: 'use_local' };
      }
      if (localCounts.total === 0 && remoteCounts.total === 0) {
        const result = await this.completePairingJoin(preview, 'merge');
        return { kind: 'auto_completed', result, mode: 'merge' };
      }

      this.status = this.config ? 'idle' : 'unlinked';
      this.emit();
      return { kind: 'conflict', preview };
    } catch (err) {
      this.status = this.config ? 'error' : 'unlinked';
      this.errorMessage = mapFriendlyError(err);
      this.emit();
      throw new Error(this.errorMessage);
    }
  }

  async completePairingJoin(
    preview: PairingConflictPreview,
    choice: InitialSyncChoice,
  ): Promise<SyncResultSummary> {
    this.status = 'syncing';
    this.errorMessage = null;
    this.emit();

    try {
      const scopes = { ...DEFAULT_SYNC_SCOPES };
      const seqSnapshot = this.mutationSeq;
      const localPayload = await this.buildLocalPayload();
      const now = this.nowServerMs();

      this.config = {
        roomId: preview.creds.roomId,
        writeToken: preview.creds.writeToken,
        masterKey: preview.creds.masterKey,
        lastRevision: preview.remoteRevision,
        lastSyncAt: now,
        autoSync: true,
        scopes,
        dirty: false,
        clockOffsetMs: this.clockOffsetMs,
      };

      if (choice === 'use_remote' && !preview.remoteRepaired) {
        await this.applyPayloadToLocal(preview.remotePayload, scopes, seqSnapshot);
        this.status = 'idle';
        this.emit();
        return { ok: true, ...countMeaningfulItems(preview.remotePayload) };
      }

      const outgoing =
        choice === 'use_remote'
          ? preview.remotePayload
          : choice === 'use_local'
            ? buildUseLocalOverridePayload(localPayload, preview.remotePayload, scopes, now)
            : mergeSyncPayloads(localPayload, preview.remotePayload, scopes, now);

      const pushed = await this.pushWithRetry(
        preview.creds,
        preview.remoteRevision,
        outgoing,
        scopes,
      );
      this.config.lastRevision = pushed.revision;
      this.config.lastSyncAt = this.nowServerMs();
      this.config.dirty = false;
      const { appliedPayload } = await this.applyPayloadToLocal(
        pushed.payload,
        scopes,
        seqSnapshot,
      );
      this.status = 'idle';
      this.emit();
      return { ok: true, ...countMeaningfulItems(appliedPayload) };
    } catch (err) {
      this.status = 'error';
      this.errorMessage = mapFriendlyError(err);
      this.emit();
      return { ok: false, errorMessage: this.errorMessage };
    }
  }

  static extractCanonicalKeyFromHistoryKey(storageKey: string): string | null {
    return canonicalKeyFromHistoryStorageKey(storageKey);
  }
}

export const SyncService = new SyncServiceImpl();
