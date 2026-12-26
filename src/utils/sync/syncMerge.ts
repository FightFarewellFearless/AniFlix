import { HistoryItemKey } from '@/types/databaseTarget';
import { HistoryJSON } from '@/types/historyJSON';
import watchLaterJSON from '@/types/watchLaterJSON';

export const SYNC_SCHEMA_VERSION = 1;
export const TOMBSTONE_TTL_MS = 35 * 24 * 60 * 60 * 1000;
export const SAME_EPISODE_TIE_WINDOW_MS = 15_000;
export const DURATION_CARRY_WINDOW_MS = 60_000;
export const MAX_SEARCH_HISTORY = 200;

export type SyncSettingKey =
  | 'colorScheme'
  | 'audioMixingMode'
  | 'enableBatteryTimeInfo'
  | 'enableNowPlayingNotification';

export interface SyncScopes {
  history: boolean;
  watchLater: boolean;
  searchHistory: boolean;
  settings: boolean;
}

export const DEFAULT_SYNC_SCOPES: SyncScopes = {
  history: true,
  watchLater: true,
  searchHistory: true,
  settings: false,
};

export interface SyncConfig {
  roomId: string;
  writeToken: string;
  masterKey: string;
  lastRevision: number;
  lastSyncAt: number | null;
  autoSync: boolean;
  scopes: SyncScopes;
  dirty: boolean;
  clockOffsetMs: number;
}

export interface SyncMeta {
  historyUpdatedAt: Record<string, number>;
  historyTombstones: Record<string, number>;
  historyClearedAllAt: number;
  watchLaterUpdatedAt: Record<string, number>;
  watchLaterTombstones: Record<string, number>;
  watchLaterClearedAllAt: number;
  searchUpdatedAt: Record<string, number>;
  searchTombstones: Record<string, number>;
  searchClearedAllAt: number;
  settingsUpdatedAt: Partial<Record<SyncSettingKey, number>>;
}

export function createEmptySyncMeta(): SyncMeta {
  return {
    historyUpdatedAt: {},
    historyTombstones: {},
    historyClearedAllAt: 0,
    watchLaterUpdatedAt: {},
    watchLaterTombstones: {},
    watchLaterClearedAllAt: 0,
    searchUpdatedAt: {},
    searchTombstones: {},
    searchClearedAllAt: 0,
    settingsUpdatedAt: {},
  };
}

export interface SyncHistoryEntry {
  item: HistoryJSON;
  updatedAt: number;
}

export interface SyncWatchLaterEntry {
  item: watchLaterJSON;
  updatedAt: number;
}

export interface SyncSearchEntry {
  query: string;
  updatedAt: number;
}

export interface SyncSettingEntry {
  value: string;
  updatedAt: number;
}

export interface SyncPayloadV1 {
  schemaVersion: 1;
  savedAt: number;
  sections: {
    history: {
      clearedAllAt: number;
      items: Record<string, SyncHistoryEntry>;
      tombstones: Record<string, number>;
    };
    watchLater: {
      clearedAllAt: number;
      items: Record<string, SyncWatchLaterEntry>;
      tombstones: Record<string, number>;
    };
    searchHistory: {
      clearedAllAt: number;
      items: Record<string, SyncSearchEntry>;
      tombstones: Record<string, number>;
    };
    settings: {
      values: Partial<Record<SyncSettingKey, SyncSettingEntry>>;
    };
  };
}

export type InitialSyncChoice = 'merge' | 'use_remote' | 'use_local';

export const SYNC_SETTING_KEYS: SyncSettingKey[] = [
  'colorScheme',
  'audioMixingMode',
  'enableBatteryTimeInfo',
  'enableNowPlayingNotification',
];

export function canonicalMediaKey(item: {
  title: string;
  isComics?: boolean;
  isMovie?: boolean;
  isNovel?: boolean;
}): string {
  const novel = item.isNovel === true;
  const comics = !novel && item.isComics === true;
  const movie = !novel && !comics && item.isMovie === true;
  return `${item.title.trim()}|${comics}|${movie}|${novel}`;
}

export function historyStorageKeyFromItem(item: {
  title: string;
  isComics?: boolean;
  isMovie?: boolean;
  isNovel?: boolean;
}): HistoryItemKey {
  const novel = item.isNovel === true;
  const comics = !novel && item.isComics === true;
  const movie = !novel && !comics && item.isMovie === true;
  return `historyItem:${item.title.trim()}:${comics}:${movie}:${novel}` as HistoryItemKey;
}

export function canonicalKeyFromHistoryStorageKey(storageKey: string): string | null {
  if (!storageKey.startsWith('historyItem:')) return null;
  const parts = storageKey.split(':');
  if (parts.length < 4) return null;
  parts.shift();
  const flags: string[] = [];
  while (
    parts.length > 0 &&
    flags.length < 3 &&
    (parts[parts.length - 1] === 'true' || parts[parts.length - 1] === 'false')
  ) {
    flags.unshift(parts.pop()!);
  }
  if (parts.length === 0 || (flags.length !== 2 && flags.length !== 3)) return null;
  const title = parts.join(':').trim();
  const isComics = flags[0] === 'true';
  const isMovie = flags[1] === 'true';
  const isNovel = flags.length === 3 ? flags[2] === 'true' : false;
  return canonicalMediaKey({ title, isComics, isMovie, isNovel });
}

export function normalizeHistoryFlags(item: HistoryJSON): HistoryJSON {
  const novel = item.isNovel === true;
  const comics = !novel && item.isComics === true;
  const movie = !novel && !comics && item.isMovie === true;
  const normalized: HistoryJSON = {
    ...(item.resolution !== undefined ? { resolution: item.resolution } : {}),
    ...(item.lastDuration !== undefined ? { lastDuration: item.lastDuration } : {}),
    title: item.title.trim(),
    episode: item.episode ?? null,
    link: item.link,
    thumbnailUrl: item.thumbnailUrl,
    date: item.date,
  };
  // Match Flutter/RN HistoryJSON flag presence rules to avoid duplicate keys on legacy restore.
  if (novel) {
    normalized.isMovie = false;
    normalized.isComics = false;
    normalized.isNovel = true;
  } else if (comics) {
    normalized.isMovie = false;
    normalized.isComics = true;
  } else if (movie) {
    normalized.isMovie = true;
  }
  return normalized;
}

export function normalizeWatchLaterFlags(item: watchLaterJSON): watchLaterJSON {
  const novel = item.isNovel === true;
  const comics = !novel && item.isComics === true;
  const movie = !novel && !comics && item.isMovie === true;
  return {
    link: item.link,
    title: item.title.trim(),
    rating: item.rating,
    releaseYear: item.releaseYear,
    thumbnailUrl: item.thumbnailUrl,
    date: item.date,
    genre: Array.isArray(item.genre) ? item.genre.map(g => String(g)) : [],
    ...(movie ? { isMovie: true } : {}),
    ...(comics ? { isComics: true } : {}),
    ...(novel ? { isNovel: true } : {}),
  };
}

export function normalizeSettingValue(key: SyncSettingKey, raw: string): string {
  const trimmed = String(raw).trim();
  if (key === 'colorScheme') {
    if (trimmed === 'light' || trimmed === 'dark') return trimmed;
    return 'auto';
  }
  if (key === 'audioMixingMode') {
    if (trimmed === 'doNotMix') return 'doNotMix';
    if (trimmed === 'mixWithOthers' || trimmed === 'mix') return 'mixWithOthers';
    if (trimmed === 'duckOthers' || trimmed === 'duck') return 'duckOthers';
    return 'auto';
  }
  return trimmed.toLowerCase() === 'true' ? 'true' : 'false';
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isValidNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function validateHistoryItem(
  raw: unknown,
  options: { salvage?: boolean; fallbackDate?: number } = {},
): { item: HistoryJSON; repaired: boolean } | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.title !== 'string' || !raw.title.trim()) return null;
  if (typeof raw.link !== 'string') return null;

  let repaired = false;

  let thumbnailUrl: string;
  if (typeof raw.thumbnailUrl === 'string') {
    thumbnailUrl = raw.thumbnailUrl;
  } else if (options.salvage && (raw.thumbnailUrl === undefined || raw.thumbnailUrl === null)) {
    thumbnailUrl = '';
    repaired = true;
  } else {
    return null;
  }

  let date: number;
  if (isValidNumber(raw.date)) {
    date = Math.trunc(raw.date);
  } else if (
    options.salvage &&
    (raw.date === undefined || raw.date === null) &&
    isValidNumber(options.fallbackDate)
  ) {
    date = Math.trunc(options.fallbackDate);
    repaired = true;
  } else {
    return null;
  }

  if (raw.episode !== null && raw.episode !== undefined && typeof raw.episode !== 'string') {
    return null;
  }

  let resolution: string | undefined;
  if (typeof raw.resolution === 'string') {
    resolution = raw.resolution;
  } else if (raw.resolution === undefined) {
    resolution = undefined;
  } else if (options.salvage && raw.resolution === null) {
    resolution = undefined;
    repaired = true;
  } else {
    return null;
  }

  let lastDuration: number | undefined;
  if (typeof raw.lastDuration === 'number' && Number.isFinite(raw.lastDuration)) {
    lastDuration = raw.lastDuration;
  } else if (raw.lastDuration === undefined) {
    lastDuration = undefined;
  } else if (options.salvage && raw.lastDuration === null) {
    lastDuration = undefined;
    repaired = true;
  } else {
    return null;
  }

  return {
    repaired,
    item: normalizeHistoryFlags({
      title: raw.title,
      episode: (raw.episode as string | null | undefined) ?? null,
      link: raw.link,
      thumbnailUrl,
      date,
      ...(resolution !== undefined ? { resolution } : {}),
      ...(lastDuration !== undefined ? { lastDuration } : {}),
      isMovie: raw.isMovie === true,
      isComics: raw.isComics === true,
      isNovel: raw.isNovel === true,
    }),
  };
}

function validateWatchLaterItem(
  raw: unknown,
  options: { salvage?: boolean; fallbackDate?: number } = {},
): { item: watchLaterJSON; repaired: boolean } | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.title !== 'string' || !raw.title.trim()) return null;
  if (typeof raw.link !== 'string') return null;

  let repaired = false;

  const readStringField = (value: unknown): string | null => {
    if (typeof value === 'string') return value;
    if (options.salvage && (value === undefined || value === null)) {
      repaired = true;
      return '';
    }
    return null;
  };

  const rating = readStringField(raw.rating);
  const releaseYear = readStringField(raw.releaseYear);
  const thumbnailUrl = readStringField(raw.thumbnailUrl);
  if (rating === null || releaseYear === null || thumbnailUrl === null) return null;

  let date: number;
  if (isValidNumber(raw.date)) {
    date = Math.trunc(raw.date);
  } else if (
    options.salvage &&
    (raw.date === undefined || raw.date === null) &&
    isValidNumber(options.fallbackDate)
  ) {
    date = Math.trunc(options.fallbackDate);
    repaired = true;
  } else {
    return null;
  }

  let genre: string[];
  if (Array.isArray(raw.genre)) {
    genre = raw.genre.map(g => String(g));
  } else if (options.salvage && (raw.genre === undefined || raw.genre === null)) {
    genre = [];
    repaired = true;
  } else {
    return null;
  }

  return {
    repaired,
    item: normalizeWatchLaterFlags({
      title: raw.title,
      link: raw.link,
      rating,
      releaseYear,
      thumbnailUrl,
      date,
      genre,
      isMovie: raw.isMovie === true,
      isComics: raw.isComics === true,
      isNovel: raw.isNovel === true,
    }),
  };
}

export function sanitizeLocalHistoryItem(
  raw: unknown,
  fallbackDate: number,
): { item: HistoryJSON; repaired: boolean } | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.title !== 'string' || !raw.title.trim()) return null;
  if (typeof raw.link !== 'string') return null;

  const safeFallback =
    isValidNumber(fallbackDate) && fallbackDate > 0 ? Math.trunc(fallbackDate) : Date.now();
  let repaired = false;

  let thumbnailUrl: string;
  if (typeof raw.thumbnailUrl === 'string') {
    thumbnailUrl = raw.thumbnailUrl;
  } else {
    thumbnailUrl = '';
    repaired = true;
  }

  let date: number;
  if (isValidNumber(raw.date) && raw.date > 0) {
    date = Math.trunc(raw.date);
  } else {
    date = safeFallback;
    repaired = true;
  }

  let episode: string | null;
  if (typeof raw.episode === 'string') {
    episode = raw.episode;
  } else if (raw.episode === null || raw.episode === undefined) {
    episode = null;
  } else {
    episode = null;
    repaired = true;
  }

  let resolution: string | undefined;
  if (typeof raw.resolution === 'string') {
    resolution = raw.resolution;
  } else if (raw.resolution !== undefined) {
    resolution = undefined;
    repaired = true;
  }

  let lastDuration: number | undefined;
  if (
    typeof raw.lastDuration === 'number' &&
    Number.isFinite(raw.lastDuration) &&
    raw.lastDuration >= 0
  ) {
    lastDuration = raw.lastDuration;
  } else if (raw.lastDuration !== undefined) {
    lastDuration = undefined;
    repaired = true;
  }

  return {
    repaired,
    item: normalizeHistoryFlags({
      title: raw.title,
      episode,
      link: raw.link,
      thumbnailUrl,
      date,
      ...(resolution !== undefined ? { resolution } : {}),
      ...(lastDuration !== undefined ? { lastDuration } : {}),
      isMovie: raw.isMovie === true,
      isComics: raw.isComics === true,
      isNovel: raw.isNovel === true,
    }),
  };
}

export function sanitizeLocalWatchLaterItem(
  raw: unknown,
  fallbackDate: number,
): { item: watchLaterJSON; repaired: boolean } | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.title !== 'string' || !raw.title.trim()) return null;
  if (typeof raw.link !== 'string') return null;

  const safeFallback =
    isValidNumber(fallbackDate) && fallbackDate > 0 ? Math.trunc(fallbackDate) : Date.now();
  let repaired = false;

  const coerceString = (v: unknown): string => {
    if (typeof v === 'string') return v;
    repaired = true;
    return '';
  };

  const rating = coerceString(raw.rating);
  const releaseYear = coerceString(raw.releaseYear);
  const thumbnailUrl = coerceString(raw.thumbnailUrl);

  let date: number;
  if (isValidNumber(raw.date) && raw.date > 0) {
    date = Math.trunc(raw.date);
  } else {
    date = safeFallback;
    repaired = true;
  }

  let genre: string[];
  if (Array.isArray(raw.genre)) {
    genre = raw.genre.map(g => String(g));
  } else {
    genre = [];
    repaired = true;
  }

  return {
    repaired,
    item: normalizeWatchLaterFlags({
      title: raw.title,
      link: raw.link,
      rating,
      releaseYear,
      thumbnailUrl,
      date,
      genre,
      isMovie: raw.isMovie === true,
      isComics: raw.isComics === true,
      isNovel: raw.isNovel === true,
    }),
  };
}

function validateTombstones(raw: unknown): Record<string, number> {
  if (!isPlainObject(raw)) {
    throw new Error('Data tombstone sync tidak valid');
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!isValidNumber(v)) {
      throw new Error('Timestamp tombstone sync tidak valid');
    }
    out[k] = Math.trunc(v);
  }
  return out;
}

function validateSyncPayloadInternal(
  raw: unknown,
  salvage: boolean,
): { payload: SyncPayloadV1; repaired: boolean } {
  if (!isPlainObject(raw)) throw new Error('Payload sync bukan objek');
  if (raw.schemaVersion !== SYNC_SCHEMA_VERSION) {
    throw new Error('Versi skema sync tidak didukung');
  }
  if (!isValidNumber(raw.savedAt)) throw new Error('Timestamp payload sync tidak valid');
  if (!isPlainObject(raw.sections)) throw new Error('Bagian data sync tidak lengkap');

  const { history, watchLater, searchHistory, settings } = raw.sections;
  if (
    !isPlainObject(history) ||
    !isPlainObject(watchLater) ||
    !isPlainObject(searchHistory) ||
    !isPlainObject(settings)
  ) {
    throw new Error('Struktur kategori sync tidak valid');
  }
  if (!isValidNumber(history.clearedAllAt) || !isPlainObject(history.items)) {
    throw new Error('Data riwayat sync tidak valid');
  }
  if (!isValidNumber(watchLater.clearedAllAt) || !isPlainObject(watchLater.items)) {
    throw new Error('Data tonton nanti sync tidak valid');
  }
  if (!isValidNumber(searchHistory.clearedAllAt) || !isPlainObject(searchHistory.items)) {
    throw new Error('Data riwayat pencarian sync tidak valid');
  }
  if (!isPlainObject(settings.values)) {
    throw new Error('Data pengaturan sync tidak valid');
  }

  let repaired = false;
  const savedAt = Math.trunc(raw.savedAt);

  const historyItems: Record<string, SyncHistoryEntry> = {};
  for (const [key, entry] of Object.entries(history.items)) {
    if (!isPlainObject(entry) || !isValidNumber(entry.updatedAt)) {
      throw new Error('Entri riwayat sync tidak valid');
    }
    const updatedAt = Math.trunc(entry.updatedAt);
    const validated = validateHistoryItem(entry.item, {
      salvage,
      fallbackDate: updatedAt > 0 ? updatedAt : savedAt,
    });
    if (!validated) throw new Error('Item riwayat sync tidak valid');
    if (validated.repaired) repaired = true;
    historyItems[key] = { item: validated.item, updatedAt };
  }

  const wlItems: Record<string, SyncWatchLaterEntry> = {};
  for (const [key, entry] of Object.entries(watchLater.items)) {
    if (!isPlainObject(entry) || !isValidNumber(entry.updatedAt)) {
      throw new Error('Entri tonton nanti sync tidak valid');
    }
    const updatedAt = Math.trunc(entry.updatedAt);
    const validated = validateWatchLaterItem(entry.item, {
      salvage,
      fallbackDate: updatedAt > 0 ? updatedAt : savedAt,
    });
    if (!validated) throw new Error('Item tonton nanti sync tidak valid');
    if (validated.repaired) repaired = true;
    wlItems[key] = { item: validated.item, updatedAt };
  }

  const searchItems: Record<string, SyncSearchEntry> = {};
  for (const [key, entry] of Object.entries(searchHistory.items)) {
    if (
      !isPlainObject(entry) ||
      typeof entry.query !== 'string' ||
      !isValidNumber(entry.updatedAt)
    ) {
      throw new Error('Entri riwayat pencarian sync tidak valid');
    }
    const trimmed = entry.query.trim();
    if (!trimmed) continue;
    searchItems[key] = { query: trimmed, updatedAt: Math.trunc(entry.updatedAt) };
  }

  const settingsValues: Partial<Record<SyncSettingKey, SyncSettingEntry>> = {};
  for (const settingKey of SYNC_SETTING_KEYS) {
    const entry = settings.values[settingKey];
    if (entry === undefined) continue;
    if (
      !isPlainObject(entry) ||
      typeof entry.value !== 'string' ||
      !isValidNumber(entry.updatedAt)
    ) {
      throw new Error('Entri pengaturan sync tidak valid');
    }
    settingsValues[settingKey] = {
      value: normalizeSettingValue(settingKey, entry.value),
      updatedAt: Math.trunc(entry.updatedAt),
    };
  }

  return {
    repaired,
    payload: {
      schemaVersion: 1,
      savedAt,
      sections: {
        history: {
          clearedAllAt: Math.trunc(history.clearedAllAt),
          items: historyItems,
          tombstones: validateTombstones(history.tombstones),
        },
        watchLater: {
          clearedAllAt: Math.trunc(watchLater.clearedAllAt),
          items: wlItems,
          tombstones: validateTombstones(watchLater.tombstones),
        },
        searchHistory: {
          clearedAllAt: Math.trunc(searchHistory.clearedAllAt),
          items: searchItems,
          tombstones: validateTombstones(searchHistory.tombstones),
        },
        settings: {
          values: settingsValues,
        },
      },
    },
  };
}

export function validateSyncPayload(raw: unknown): SyncPayloadV1 {
  return validateSyncPayloadInternal(raw, false).payload;
}

export function validateSyncPayloadWithRepair(raw: unknown): {
  payload: SyncPayloadV1;
  repaired: boolean;
} {
  return validateSyncPayloadInternal(raw, true);
}

export function createEmptySyncPayload(nowMs: number): SyncPayloadV1 {
  return {
    schemaVersion: 1,
    savedAt: nowMs,
    sections: {
      history: { clearedAllAt: 0, items: {}, tombstones: {} },
      watchLater: { clearedAllAt: 0, items: {}, tombstones: {} },
      searchHistory: { clearedAllAt: 0, items: {}, tombstones: {} },
      settings: { values: {} },
    },
  };
}

export function countMeaningfulItems(payload: SyncPayloadV1): {
  historyCount: number;
  watchLaterCount: number;
  searchCount: number;
  total: number;
} {
  const historyCount = Object.keys(payload.sections.history.items).length;
  const watchLaterCount = Object.keys(payload.sections.watchLater.items).length;
  const searchCount = Object.keys(payload.sections.searchHistory.items).length;
  return {
    historyCount,
    watchLaterCount,
    searchCount,
    total: historyCount + watchLaterCount,
  };
}

function resolveHistoryWinner(a: SyncHistoryEntry, b: SyncHistoryEntry): SyncHistoryEntry {
  const sameEpisode =
    a.item.link === b.item.link && (a.item.episode ?? '') === (b.item.episode ?? '');
  const timeDiff = Math.abs(a.updatedAt - b.updatedAt);

  if (sameEpisode) {
    if (timeDiff <= SAME_EPISODE_TIE_WINDOW_MS) {
      const durA = a.item.lastDuration ?? -1;
      const durB = b.item.lastDuration ?? -1;
      if (durA !== durB) return durA > durB ? a : b;
      if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
      return a.item.date >= b.item.date ? a : b;
    }
    const winner = a.updatedAt > b.updatedAt ? a : b;
    const loser = winner === a ? b : a;
    if (
      winner.item.lastDuration === undefined &&
      loser.item.lastDuration !== undefined &&
      timeDiff <= DURATION_CARRY_WINDOW_MS
    ) {
      return {
        updatedAt: winner.updatedAt,
        item: normalizeHistoryFlags({
          ...winner.item,
          lastDuration: loser.item.lastDuration,
        }),
      };
    }
    return winner;
  }

  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  if (a.item.date !== b.item.date) return a.item.date > b.item.date ? a : b;
  return a.item.link >= b.item.link ? a : b;
}

function pruneTombstone(itemDelAt: number, clearedAllAt: number, nowServerMs: number): boolean {
  return itemDelAt > clearedAllAt && nowServerMs - itemDelAt <= TOMBSTONE_TTL_MS;
}

export function mergeSyncPayloads(
  local: SyncPayloadV1,
  remote: SyncPayloadV1,
  scopes: SyncScopes,
  nowServerMs: number,
): SyncPayloadV1 {
  const merged = createEmptySyncPayload(nowServerMs);

  // Disabled scopes keep the remote compartment untouched so one device never wipes another.
  if (!scopes.history) {
    merged.sections.history = remote.sections.history;
  } else {
    const lh = local.sections.history;
    const rh = remote.sections.history;
    const clearedAllAt = Math.max(lh.clearedAllAt, rh.clearedAllAt);
    const keys = new Set<string>([
      ...Object.keys(lh.items),
      ...Object.keys(rh.items),
      ...Object.keys(lh.tombstones),
      ...Object.keys(rh.tombstones),
    ]);
    const items: Record<string, SyncHistoryEntry> = {};
    const tombstones: Record<string, number> = {};

    for (const key of keys) {
      const lEntry = lh.items[key];
      const rEntry = rh.items[key];
      const itemDelAt = Math.max(lh.tombstones[key] ?? 0, rh.tombstones[key] ?? 0);
      const delAt = Math.max(clearedAllAt, itemDelAt);
      const winner =
        lEntry && rEntry ? resolveHistoryWinner(lEntry, rEntry) : lEntry || rEntry || null;

      if (winner && winner.updatedAt > delAt) {
        items[key] = {
          item: normalizeHistoryFlags(winner.item),
          updatedAt: winner.updatedAt,
        };
      } else if (pruneTombstone(itemDelAt, clearedAllAt, nowServerMs)) {
        tombstones[key] = itemDelAt;
      }
    }
    merged.sections.history = { clearedAllAt, items, tombstones };
  }

  if (!scopes.watchLater) {
    merged.sections.watchLater = remote.sections.watchLater;
  } else {
    const lw = local.sections.watchLater;
    const rw = remote.sections.watchLater;
    const clearedAllAt = Math.max(lw.clearedAllAt, rw.clearedAllAt);
    const keys = new Set<string>([
      ...Object.keys(lw.items),
      ...Object.keys(rw.items),
      ...Object.keys(lw.tombstones),
      ...Object.keys(rw.tombstones),
    ]);
    const items: Record<string, SyncWatchLaterEntry> = {};
    const tombstones: Record<string, number> = {};

    for (const key of keys) {
      const lEntry = lw.items[key];
      const rEntry = rw.items[key];
      const itemDelAt = Math.max(lw.tombstones[key] ?? 0, rw.tombstones[key] ?? 0);
      const delAt = Math.max(clearedAllAt, itemDelAt);
      const winner =
        lEntry && rEntry
          ? lEntry.updatedAt !== rEntry.updatedAt
            ? lEntry.updatedAt > rEntry.updatedAt
              ? lEntry
              : rEntry
            : lEntry.item.date >= rEntry.item.date
              ? lEntry
              : rEntry
          : lEntry || rEntry || null;

      if (winner && winner.updatedAt > delAt) {
        items[key] = {
          item: normalizeWatchLaterFlags(winner.item),
          updatedAt: winner.updatedAt,
        };
      } else if (pruneTombstone(itemDelAt, clearedAllAt, nowServerMs)) {
        tombstones[key] = itemDelAt;
      }
    }
    merged.sections.watchLater = { clearedAllAt, items, tombstones };
  }

  if (!scopes.searchHistory) {
    merged.sections.searchHistory = remote.sections.searchHistory;
  } else {
    const ls = local.sections.searchHistory;
    const rs = remote.sections.searchHistory;
    const clearedAllAt = Math.max(ls.clearedAllAt, rs.clearedAllAt);
    const keys = new Set<string>([
      ...Object.keys(ls.items),
      ...Object.keys(rs.items),
      ...Object.keys(ls.tombstones),
      ...Object.keys(rs.tombstones),
    ]);
    const alive: SyncSearchEntry[] = [];
    const tombstones: Record<string, number> = {};

    for (const key of keys) {
      const lEntry = ls.items[key];
      const rEntry = rs.items[key];
      const itemDelAt = Math.max(ls.tombstones[key] ?? 0, rs.tombstones[key] ?? 0);
      const delAt = Math.max(clearedAllAt, itemDelAt);
      const winner =
        lEntry && rEntry
          ? lEntry.updatedAt >= rEntry.updatedAt
            ? lEntry
            : rEntry
          : lEntry || rEntry || null;

      if (winner && winner.updatedAt > delAt) {
        alive.push({ query: winner.query.trim(), updatedAt: winner.updatedAt });
      } else if (pruneTombstone(itemDelAt, clearedAllAt, nowServerMs)) {
        tombstones[key] = itemDelAt;
      }
    }

    alive.sort((a, b) => b.updatedAt - a.updatedAt);
    const items: Record<string, SyncSearchEntry> = {};
    for (const entry of alive.slice(0, MAX_SEARCH_HISTORY)) {
      items[entry.query] = entry;
    }
    merged.sections.searchHistory = { clearedAllAt, items, tombstones };
  }

  if (!scopes.settings) {
    merged.sections.settings = remote.sections.settings;
  } else {
    const values: Partial<Record<SyncSettingKey, SyncSettingEntry>> = {};
    for (const key of SYNC_SETTING_KEYS) {
      const lEntry = local.sections.settings.values[key];
      const rEntry = remote.sections.settings.values[key];
      const winner =
        lEntry && rEntry
          ? lEntry.updatedAt >= rEntry.updatedAt
            ? lEntry
            : rEntry
          : lEntry || rEntry;
      if (winner) {
        values[key] = {
          value: normalizeSettingValue(key, winner.value),
          updatedAt: winner.updatedAt,
        };
      }
    }
    merged.sections.settings = { values };
  }

  return merged;
}

/**
 * Builds the authoritative payload when the user chooses to overwrite the remote room
 * with local data during initial pairing. Stamps clearedAllAt so stale remote items stay deleted.
 */
export function buildUseLocalOverridePayload(
  local: SyncPayloadV1,
  remote: SyncPayloadV1,
  scopes: SyncScopes,
  nowServerMs: number,
): SyncPayloadV1 {
  const out = createEmptySyncPayload(nowServerMs);
  const stamp = Math.max(
    nowServerMs,
    remote.sections.history.clearedAllAt + 1,
    remote.sections.watchLater.clearedAllAt + 1,
    remote.sections.searchHistory.clearedAllAt + 1,
  );

  if (!scopes.history) {
    out.sections.history = remote.sections.history;
  } else {
    const items: Record<string, SyncHistoryEntry> = {};
    for (const [key, entry] of Object.entries(local.sections.history.items)) {
      items[key] = {
        item: normalizeHistoryFlags(entry.item),
        updatedAt: Math.max(entry.updatedAt, stamp + 1),
      };
    }
    out.sections.history = { clearedAllAt: stamp, items, tombstones: {} };
  }

  if (!scopes.watchLater) {
    out.sections.watchLater = remote.sections.watchLater;
  } else {
    const items: Record<string, SyncWatchLaterEntry> = {};
    for (const [key, entry] of Object.entries(local.sections.watchLater.items)) {
      items[key] = {
        item: normalizeWatchLaterFlags(entry.item),
        updatedAt: Math.max(entry.updatedAt, stamp + 1),
      };
    }
    out.sections.watchLater = { clearedAllAt: stamp, items, tombstones: {} };
  }

  if (!scopes.searchHistory) {
    out.sections.searchHistory = remote.sections.searchHistory;
  } else {
    const items: Record<string, SyncSearchEntry> = {};
    for (const [key, entry] of Object.entries(local.sections.searchHistory.items)) {
      items[key] = {
        query: entry.query.trim(),
        updatedAt: Math.max(entry.updatedAt, stamp + 1),
      };
    }
    out.sections.searchHistory = { clearedAllAt: stamp, items, tombstones: {} };
  }

  if (!scopes.settings) {
    out.sections.settings = remote.sections.settings;
  } else {
    const values: Partial<Record<SyncSettingKey, SyncSettingEntry>> = {};
    for (const key of SYNC_SETTING_KEYS) {
      const entry = local.sections.settings.values[key];
      if (entry) {
        values[key] = {
          value: normalizeSettingValue(key, entry.value),
          updatedAt: Math.max(entry.updatedAt, stamp + 1),
        };
      }
    }
    out.sections.settings = { values };
  }

  return out;
}
