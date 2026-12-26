import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

jest.mock('react-native', () => ({
  Appearance: { setColorScheme: jest.fn() },
}));
jest.mock('@utils/DatabaseManager', () => ({
  DatabaseManager: {
    getRaw: jest.fn(async () => null),
    getAllKeys: jest.fn(async () => []),
    setBatch: jest.fn(async () => undefined),
    flush: jest.fn(async () => undefined),
    mutate: jest.fn(async (fn: any) =>
      fn({
        get: async () => null,
        getRaw: async () => null,
        getAllKeys: async () => [],
        set: async () => undefined,
        delete: async () => undefined,
        setBatch: async () => undefined,
      }),
    ),
  },
}));

import {
  decryptEnvelope,
  derivePairingIdAndWrapKey,
  encryptEnvelope,
  formatPairingCode,
  generatePairingCode,
  normalizePairingCode,
  unwrapRoomCredentials,
  wrapRoomCredentials,
  generateRoomCredentials,
} from '../src/utils/sync/syncCrypto';
import {
  canonicalMediaKey,
  createEmptySyncPayload,
  DEFAULT_SYNC_SCOPES,
  mergeSyncPayloads,
  SyncPayloadV1,
  validateSyncPayload,
  validateSyncPayloadWithRepair,
} from '../src/utils/sync/syncMerge';
import {
  SYNC_CONFIG_KEY,
  SYNC_META_KEY,
  SyncServiceImpl,
  SyncStorageAdapter,
} from '../src/utils/sync/syncService';

const { createSyncRouter } = require('../server/syncModule');

function createMemoryStorage(initial: Record<string, string> = {}): SyncStorageAdapter & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    async getRaw(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    async getAllKeys() {
      return Array.from(data.keys());
    },
    async setBatch(entries: Record<string, string>, deleteKeys: string[] = []) {
      for (const [k, v] of Object.entries(entries)) data.set(k, v);
      for (const k of deleteKeys) data.delete(k);
    },
  };
}

describe('RN sync crypto and golden cross-platform vector', () => {
  test('matches Node.js crypto golden vector byte-for-byte', () => {
    const code = 'K7M9P4X2';
    const expectedPairingId = 'cdae988910d30eba730f476bd6fb814f689556e70153bd35d413544b4aa2f19d';
    const expectedWrapMasterHex =
      '6786cc2849a1620e556148e61cae77f74fbc5854a2de16e7e517d688979c25b1';
    const iv = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    const plaintext = '{"v":1,"roomId":"0123456789abcdef0123456789abcdef","msg":"Halo AniFlix"}';
    const expectedEnvelope =
      '{"v":1,"alg":"A256CBC-HS256","iv":"AAECAwQFBgcICQoLDA0ODw==","ct":"D5SGXxOfw4/FUUKSA1MHuW4Mj14GCt2lYI8dd+1P4DtXKB+0q+xatM8p2okMBxvsens67Sqli0YfIUzJjuy+7Myui+Xv8xzLPlikYNIXC/8=","tag":"h3sy/zNTRPC3lh25gdo6F2RIOQJFpVuklGO+nXPgoCI="}';

    const derived = derivePairingIdAndWrapKey('k7m9-p4x2');
    expect(derived.normalizedCode).toBe(code);
    expect(derived.pairingId).toBe(expectedPairingId);
    expect(derived.wrapMasterHex).toBe(expectedWrapMasterHex);

    const actualEnvelope = encryptEnvelope(plaintext, derived.wrapMasterHex, expectedPairingId, iv);
    expect(actualEnvelope).toBe(expectedEnvelope);

    const decrypted = decryptEnvelope(expectedEnvelope, derived.wrapMasterHex, expectedPairingId);
    expect(decrypted).toBe(plaintext);

    const tampered = expectedEnvelope.replace(
      'AAECAwQFBgcICQoLDA0ODw==',
      'AAECAwQFBgcICQoLDA0OEw==',
    );
    expect(() => decryptEnvelope(tampered, derived.wrapMasterHex, expectedPairingId)).toThrow();
    expect(() => decryptEnvelope(expectedEnvelope, derived.wrapMasterHex, 'wrong-aad')).toThrow();
  });

  test('generates valid pairing codes and wraps/unwraps credentials', () => {
    const code = generatePairingCode();
    expect(normalizePairingCode(formatPairingCode(code))).toBe(code);
    const creds = generateRoomCredentials();
    const { wrappedSecret } = wrapRoomCredentials(creds, code);
    expect(unwrapRoomCredentials(wrappedSecret, code)).toEqual(creds);
    expect(() => unwrapRoomCredentials(wrappedSecret, 'ABCD2345')).toThrow();
  });
});

describe('RN sync merge rules', () => {
  test('honors tombstones unless newer data arrives, tie-breaks same episode duration, and isolates disabled scopes', () => {
    const now = 2_000_000;
    const local = createEmptySyncPayload(now);
    const remote = createEmptySyncPayload(now);

    const animeKey = canonicalMediaKey({ title: 'Frieren', isMovie: false });
    local.sections.history.items[animeKey] = {
      updatedAt: 1_500_000,
      item: {
        title: 'Frieren',
        episode: 'Episode 10',
        link: 'https://example.com/frieren-10',
        thumbnailUrl: 'https://img.example/f.jpg',
        date: 1_400_000,
        lastDuration: 900,
      },
    };
    remote.sections.history.items[animeKey] = {
      updatedAt: 1_505_000,
      item: {
        title: 'Frieren',
        episode: 'Episode 10',
        link: 'https://example.com/frieren-10',
        thumbnailUrl: 'https://img.example/f.jpg',
        date: 1_400_000,
        lastDuration: 420,
      },
    };

    const deletedKey = canonicalMediaKey({ title: 'OldShow' });
    local.sections.history.tombstones[deletedKey] = 1_600_000;
    remote.sections.history.items[deletedKey] = {
      updatedAt: 1_550_000,
      item: {
        title: 'OldShow',
        episode: 'Episode 1',
        link: 'https://example.com/old-1',
        thumbnailUrl: 'https://img.example/o.jpg',
        date: 1_550_000,
      },
    };

    const revivedKey = canonicalMediaKey({ title: 'RevivedShow' });
    local.sections.history.tombstones[revivedKey] = 1_600_000;
    remote.sections.history.items[revivedKey] = {
      updatedAt: 1_700_000,
      item: {
        title: 'RevivedShow',
        episode: 'Episode 2',
        link: 'https://example.com/rev-2',
        thumbnailUrl: 'https://img.example/r.jpg',
        date: 1_700_000,
      },
    };

    local.sections.searchHistory.items['local only'] = {
      query: 'local only',
      updatedAt: 1_900_000,
    };
    remote.sections.searchHistory.items['remote keep'] = {
      query: 'remote keep',
      updatedAt: 1_800_000,
    };

    const merged = mergeSyncPayloads(
      local,
      remote,
      { ...DEFAULT_SYNC_SCOPES, searchHistory: false },
      now,
    );

    expect(merged.sections.history.items[animeKey]?.item.lastDuration).toBe(900);
    expect(merged.sections.history.items[deletedKey]).toBeUndefined();
    expect(merged.sections.history.items[revivedKey]).toBeDefined();
    // Disabled searchHistory scope preserves remote unchanged.
    expect(Object.keys(merged.sections.searchHistory.items)).toEqual(['remote keep']);
    expect(() => validateSyncPayload(merged)).not.toThrow();
  });

  test('clearedAllAt removes older items while keeping newer ones', () => {
    const now = 5_000_000;
    const local: SyncPayloadV1 = createEmptySyncPayload(now);
    const remote: SyncPayloadV1 = createEmptySyncPayload(now);
    local.sections.history.clearedAllAt = 3_000_000;

    const oldKey = canonicalMediaKey({ title: 'BeforeClear' });
    const newKey = canonicalMediaKey({ title: 'AfterClear' });
    remote.sections.history.items[oldKey] = {
      updatedAt: 2_500_000,
      item: {
        title: 'BeforeClear',
        episode: 'Episode 1',
        link: 'https://example.com/1',
        thumbnailUrl: 'https://img.example/1.jpg',
        date: 2_500_000,
      },
    };
    remote.sections.history.items[newKey] = {
      updatedAt: 3_500_000,
      item: {
        title: 'AfterClear',
        episode: 'Episode 2',
        link: 'https://example.com/2',
        thumbnailUrl: 'https://img.example/2.jpg',
        date: 3_500_000,
      },
    };

    const merged = mergeSyncPayloads(local, remote, DEFAULT_SYNC_SCOPES, now);
    expect(merged.sections.history.items[oldKey]).toBeUndefined();
    expect(merged.sections.history.items[newKey]).toBeDefined();
  });
});

describe('RN SyncService end-to-end against live syncModule server', () => {
  test('pairs two devices, auto-syncs empty device, merges updates, and reseeds expired room', async () => {
    let fakeNow = 1_750_000_000_000;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aniflix-rn-sync-e2e-'));
    const syncRouter = createSyncRouter({
      dbPath: path.join(tempDir, 'sync.db'),
      cleanupIntervalMs: 0,
      now: () => fakeNow,
    });
    const server = http.createServer((req, res) => {
      if ((req.url || '').startsWith('/api/sync')) {
        req.url = (req.url || '').slice('/api/sync'.length) || '/';
        return syncRouter(req, res, () => {
          res.statusCode = 404;
          res.end('{}');
        });
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/api/sync`;

    try {
      const storeA = createMemoryStorage({
        historyKeyCollectionsOrder: JSON.stringify(['historyItem:Naruto:false:false:false']),
        'historyItem:Naruto:false:false:false': JSON.stringify({
          title: 'Naruto',
          episode: 'Episode 12',
          link: 'https://example.com/naruto-12',
          thumbnailUrl: 'https://img.example/n.jpg',
          date: fakeNow - 10_000,
          lastDuration: 600,
        }),
        watchLater: JSON.stringify([
          {
            title: 'Bleach',
            link: 'https://example.com/bleach',
            rating: '8.5',
            releaseYear: '2004',
            thumbnailUrl: 'https://img.example/b.jpg',
            date: fakeNow - 20_000,
            genre: ['Action'],
          },
        ]),
        searchHistory: JSON.stringify(['naruto']),
        colorScheme: 'dark',
      });
      const storeB = createMemoryStorage({
        historyKeyCollectionsOrder: '[]',
        watchLater: '[]',
        searchHistory: '[]',
        colorScheme: 'light',
      });

      const deviceA = new SyncServiceImpl();
      deviceA.configureForTest({ baseUrl, storage: storeA });
      const deviceB = new SyncServiceImpl();
      deviceB.configureForTest({ baseUrl, storage: storeB });

      const hostSession = await deviceA.createPairingSession();
      const joinOutcome = await deviceB.previewPairingJoin(hostSession.formattedCode);
      expect(joinOutcome.kind).toBe('auto_completed');
      expect(storeB.data.get('historyItem:Naruto:false:false:false')).toContain('Episode 12');
      expect(storeB.data.get('watchLater')).toContain('Bleach');
      // Settings default OFF so device B keeps light theme.
      expect(storeB.data.get('colorScheme')).toBe('light');

      const status = await deviceA.pollPairingStatus(hostSession.pairingId);
      expect(status.status).toBe('claimed');

      // Delete Bleach on device B, then sync A -> B's deletion propagates to A.
      fakeNow += 60_000;
      storeB.data.set('watchLater', '[]');
      deviceB.recordWatchLaterDeletion({ title: 'Bleach' });
      const bPush = await deviceB.syncNow();
      expect(bPush.ok).toBe(true);

      const aPull = await deviceA.syncNow();
      expect(aPull.ok).toBe(true);
      expect(JSON.parse(storeA.data.get('watchLater') || '[]')).toEqual([]);

      // Simulate 31 days inactivity -> room expires -> device A auto-reseeds without re-pairing.
      fakeNow += 31 * 24 * 60 * 60 * 1000;
      const reseedRes = await deviceA.syncNow();
      expect(reseedRes.ok).toBe(true);
      expect(reseedRes.reseeded).toBe(true);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await syncRouter.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('writes only changed items on pull and performs zero disk writes when upToDate', async () => {
    let fakeNow = 1_760_000_000_000;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aniflix-rn-sync-delta-'));
    const syncRouter = createSyncRouter({
      dbPath: path.join(tempDir, 'sync.db'),
      cleanupIntervalMs: 0,
      now: () => fakeNow,
    });
    const server = http.createServer((req, res) => {
      if ((req.url || '').startsWith('/api/sync')) {
        req.url = (req.url || '').slice('/api/sync'.length) || '/';
        return syncRouter(req, res, () => {
          res.statusCode = 404;
          res.end('{}');
        });
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/api/sync`;

    const makeTrackedStorage = (initial: Record<string, string>) => {
      const base = createMemoryStorage(initial);
      const writtenKeys: string[] = [];
      let batchCalls = 0;
      return {
        ...base,
        writtenKeys,
        getBatchCalls: () => batchCalls,
        resetMetrics: () => {
          writtenKeys.length = 0;
          batchCalls = 0;
        },
        async setBatch(entries: Record<string, string>, deleteKeys: string[] = []) {
          batchCalls++;
          writtenKeys.push(...Object.keys(entries));
          await base.setBatch(entries, deleteKeys);
        },
      };
    };

    try {
      const initialHistoryKeys = [
        'historyItem:ShowA:false:false:false',
        'historyItem:ShowB:false:false:false',
        'historyItem:ShowC:false:false:false',
      ];
      const baseData: Record<string, string> = {
        historyKeyCollectionsOrder: JSON.stringify(initialHistoryKeys),
        watchLater: '[]',
        searchHistory: '[]',
      };
      for (const [idx, key] of initialHistoryKeys.entries()) {
        const title = key.split(':')[1];
        baseData[key] = JSON.stringify({
          title,
          episode: 'Episode 1',
          link: `https://example.com/${title}-1`,
          thumbnailUrl: 'https://img.example/t.jpg',
          date: fakeNow - idx * 1000,
          lastDuration: 60,
        });
      }

      const storeA = makeTrackedStorage(baseData);
      const storeB = makeTrackedStorage({
        historyKeyCollectionsOrder: '[]',
        watchLater: '[]',
        searchHistory: '[]',
      });

      const deviceA = new SyncServiceImpl();
      deviceA.configureForTest({ baseUrl, storage: storeA });
      const deviceB = new SyncServiceImpl();
      deviceB.configureForTest({ baseUrl, storage: storeB });

      const session = await deviceA.createPairingSession();
      await deviceB.previewPairingJoin(session.formattedCode);

      // No-op upToDate check must perform 0 setBatch calls.
      storeB.resetMetrics();
      const upToDateRes = await deviceB.syncNow();
      expect(upToDateRes.ok).toBe(true);
      expect(upToDateRes.upToDate).toBe(true);
      expect(storeB.getBatchCalls()).toBe(0);

      // Update only ShowB on device A and push; device B must write only ShowB (not ShowA or ShowC).
      fakeNow += 60_000;
      storeA.data.set(
        'historyItem:ShowB:false:false:false',
        JSON.stringify({
          title: 'ShowB',
          episode: 'Episode 2',
          link: 'https://example.com/ShowB-2',
          thumbnailUrl: 'https://img.example/t.jpg',
          date: fakeNow,
          lastDuration: 120,
        }),
      );
      deviceA.recordHistoryMutation('ShowB|false|false|false', false);
      const pushRes = await deviceA.syncNow();
      expect(pushRes.ok).toBe(true);

      storeB.resetMetrics();
      const pullRes = await deviceB.syncNow();
      expect(pullRes.ok).toBe(true);
      const writtenHistory = storeB.writtenKeys.filter(k => k.startsWith('historyItem:'));
      expect(writtenHistory).toEqual(['historyItem:ShowB:false:false:false']);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await syncRouter.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('recovers poisoned remote room with missing history date and heals both local and server', async () => {
    let fakeNow = 1_770_000_000_000;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aniflix-rn-sync-heal-'));
    const syncRouter = createSyncRouter({
      dbPath: path.join(tempDir, 'sync.db'),
      cleanupIntervalMs: 0,
      now: () => fakeNow,
    });
    const server = http.createServer((req, res) => {
      if ((req.url || '').startsWith('/api/sync')) {
        req.url = (req.url || '').slice('/api/sync'.length) || '/';
        return syncRouter(req, res, () => {
          res.statusCode = 404;
          res.end('{}');
        });
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/api/sync`;

    try {
      const creds = generateRoomCredentials();
      const poisonedPayload = {
        schemaVersion: 1,
        savedAt: fakeNow,
        sections: {
          history: {
            clearedAllAt: 0,
            items: {
              'Frieren|false|false|false': {
                updatedAt: fakeNow - 5_000,
                item: {
                  title: 'Frieren',
                  episode: 'Episode 12',
                  link: 'https://example.com/frieren-12',
                  thumbnailUrl: 'https://img.example/f.jpg',
                  lastDuration: 320,
                  // date intentionally omitted (simulating legacy bug corruption)
                },
              },
            },
            tombstones: {},
          },
          watchLater: { clearedAllAt: 0, items: {}, tombstones: {} },
          searchHistory: { clearedAllAt: 0, items: {}, tombstones: {} },
          settings: { values: {} },
        },
      };

      // Strict validator must reject missing date so corrupted payloads can never be uploaded.
      expect(() => validateSyncPayload(poisonedPayload)).toThrow('Item riwayat sync tidak valid');
      // Salvage validator must recover date from entry.updatedAt and flag repaired=true.
      const repairedCheck = validateSyncPayloadWithRepair(poisonedPayload);
      expect(repairedCheck.repaired).toBe(true);
      expect(
        repairedCheck.payload.sections.history.items['Frieren|false|false|false'].item.date,
      ).toBe(fakeNow - 5_000);

      // Seed the server directly with the poisoned ciphertext (as if uploaded by old version).
      const poisonedCiphertext = encryptEnvelope(
        JSON.stringify(poisonedPayload),
        creds.masterKey,
        creds.roomId,
      );
      const crypto = require('node:crypto');
      const poisonedSha = crypto
        .createHash('sha256')
        .update(poisonedCiphertext, 'utf8')
        .digest('hex');
      const putRes = await fetch(`${baseUrl}/rooms/${creds.roomId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Sync-Token': creds.writeToken,
        },
        body: JSON.stringify({
          baseRevision: 0,
          ciphertext: poisonedCiphertext,
          payloadSha256: poisonedSha,
          allowCreate: true,
        }),
      });
      expect(putRes.status).toBe(201);

      // Device A already reopened Frieren locally (so local has a fresh date, dirty=true) and syncs.
      const storeA = createMemoryStorage({
        historyKeyCollectionsOrder: JSON.stringify(['historyItem:Frieren:false:false:false']),
        'historyItem:Frieren:false:false:false': JSON.stringify({
          title: 'Frieren',
          episode: 'Episode 12',
          link: 'https://example.com/frieren-12',
          thumbnailUrl: 'https://img.example/f.jpg',
          date: fakeNow + 1_000,
          lastDuration: 320,
        }),
        watchLater: '[]',
        searchHistory: '[]',
        [SYNC_CONFIG_KEY]: JSON.stringify({
          roomId: creds.roomId,
          writeToken: creds.writeToken,
          masterKey: creds.masterKey,
          lastRevision: 1,
          lastSyncAt: fakeNow,
          autoSync: true,
          scopes: { ...DEFAULT_SYNC_SCOPES },
          dirty: true,
          clockOffsetMs: 0,
        }),
        [SYNC_META_KEY]: JSON.stringify({
          historyUpdatedAt: { 'Frieren|false|false|false': fakeNow + 1_000 },
          historyTombstones: {},
          historyClearedAllAt: 0,
          watchLaterUpdatedAt: {},
          watchLaterTombstones: {},
          watchLaterClearedAllAt: 0,
          searchUpdatedAt: {},
          searchTombstones: {},
          searchClearedAllAt: 0,
          settingsUpdatedAt: {},
        }),
      });

      const deviceA = new SyncServiceImpl();
      deviceA.configureForTest({ baseUrl, storage: storeA });
      const syncRes = await deviceA.syncNow();
      expect(syncRes.ok).toBe(true);

      // Verify the server room is now healed and passes strict validation for all other clients.
      const getHealed = await fetch(`${baseUrl}/rooms/${creds.roomId}`, {
        headers: { 'X-Sync-Token': creds.writeToken },
      });
      const healedBody = (await getHealed.json()) as { ciphertext: string; revision: number };
      expect(healedBody.revision).toBe(2);
      const healedPlain = JSON.parse(
        decryptEnvelope(healedBody.ciphertext, creds.masterKey, creds.roomId),
      );
      expect(() => validateSyncPayload(healedPlain)).not.toThrow();
      expect(healedPlain.sections.history.items['Frieren|false|false|false'].item.date).toBe(
        fakeNow + 1_000,
      );

      // Also verify local corrupted item (missing date) is self-healed before upload.
      const storeB = createMemoryStorage({
        historyKeyCollectionsOrder: JSON.stringify(['historyItem:LocalBroken:false:false:false']),
        'historyItem:LocalBroken:false:false:false': JSON.stringify({
          title: 'LocalBroken',
          episode: 'Episode 3',
          link: 'https://example.com/lb-3',
          thumbnailUrl: 'https://img.example/lb.jpg',
          lastDuration: 95,
        }),
        watchLater: '[]',
        searchHistory: '[]',
      });
      const deviceB = new SyncServiceImpl();
      deviceB.configureForTest({ baseUrl, storage: storeB });
      const localPayloadB = await deviceB.buildLocalPayload();
      expect(() => validateSyncPayload(localPayloadB)).not.toThrow();
      const healedLocalRow = JSON.parse(
        storeB.data.get('historyItem:LocalBroken:false:false:false') || '{}',
      );
      expect(typeof healedLocalRow.date).toBe('number');
      expect(healedLocalRow.date).toBeGreaterThan(0);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await syncRouter.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('does not delete or lose concurrent history mutations arriving while sync network request is in flight', async () => {
    let fakeNow = 1_780_000_000_000;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aniflix-rn-sync-race-'));
    const syncRouter = createSyncRouter({
      dbPath: path.join(tempDir, 'sync.db'),
      cleanupIntervalMs: 0,
      now: () => fakeNow,
    });

    const putGate: { release: (() => void) | null } = { release: null };
    let putIntercepted = false;
    let onPutStarted: (() => void) | null = null;
    const putStartedPromise = new Promise<void>(resolve => {
      onPutStarted = resolve;
    });

    const server = http.createServer((req, res) => {
      if ((req.url || '').startsWith('/api/sync')) {
        const shouldDelayPut =
          req.method === 'PUT' && !putIntercepted && (req.url || '').includes('/rooms/');
        const forward = () => {
          req.url = (req.url || '').slice('/api/sync'.length) || '/';
          return syncRouter(req, res, () => {
            res.statusCode = 404;
            res.end('{}');
          });
        };
        if (shouldDelayPut) {
          putIntercepted = true;
          onPutStarted?.();
          new Promise<void>(resolve => {
            putGate.release = resolve;
          }).then(forward);
          return;
        }
        return forward();
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/api/sync`;

    try {
      const storeA = createMemoryStorage({
        historyKeyCollectionsOrder: JSON.stringify(['historyItem:ExistingShow:false:false:false']),
        'historyItem:ExistingShow:false:false:false': JSON.stringify({
          title: 'ExistingShow',
          episode: 'Episode 1',
          link: 'https://example.com/existing-1',
          thumbnailUrl: 'https://img.example/e.jpg',
          date: fakeNow - 10_000,
        }),
        watchLater: '[]',
        searchHistory: '[]',
      });
      const storeB = createMemoryStorage({
        historyKeyCollectionsOrder: '[]',
        watchLater: '[]',
        searchHistory: '[]',
      });

      const deviceA = new SyncServiceImpl();
      deviceA.configureForTest({ baseUrl, storage: storeA });
      const deviceB = new SyncServiceImpl();
      deviceB.configureForTest({ baseUrl, storage: storeB });

      // Initial pairing completes cleanly before enabling delayed PUT.
      putIntercepted = true;
      const session = await deviceA.createPairingSession();
      await deviceB.previewPairingJoin(session.formattedCode);

      // Now trigger a dirty sync on deviceA whose PUT is paused in-flight.
      putIntercepted = false;
      fakeNow += 5_000;
      deviceA.recordHistoryMutation('ExistingShow|false|false|false', false);
      const syncPromise = deviceA.syncNow();
      await putStartedPromise;

      // While PUT is in flight, user starts streaming a brand-new anime on deviceA.
      fakeNow += 2_000;
      storeA.data.set(
        'historyItem:ConcurrentAnime:false:false:false',
        JSON.stringify({
          title: 'ConcurrentAnime',
          episode: 'Episode 1',
          link: 'https://example.com/concurrent-1',
          thumbnailUrl: 'https://img.example/c.jpg',
          date: fakeNow,
        }),
      );
      storeA.data.set(
        'historyKeyCollectionsOrder',
        JSON.stringify([
          'historyItem:ConcurrentAnime:false:false:false',
          'historyItem:ExistingShow:false:false:false',
        ]),
      );
      deviceA.recordHistoryMutation('ConcurrentAnime|false|false|false', false);

      // Let the in-flight PUT finish and apply to local storage.
      putGate.release?.();
      const firstSync = await syncPromise;
      expect(firstSync.ok).toBe(true);

      // ConcurrentAnime MUST NOT have been deleted by applyPayloadToLocal, and dirty MUST stay true.
      expect(storeA.data.get('historyItem:ConcurrentAnime:false:false:false')).toContain(
        'ConcurrentAnime',
      );
      expect(JSON.parse(storeA.data.get('historyKeyCollectionsOrder') || '[]')).toContain(
        'historyItem:ConcurrentAnime:false:false:false',
      );
      expect(deviceA.getSnapshot().dirty).toBe(true);

      // Follow-up sync pushes ConcurrentAnime cleanly to Device B.
      const secondSync = await deviceA.syncNow();
      expect(secondSync.ok).toBe(true);
      const pullB = await deviceB.syncNow();
      expect(pullB.ok).toBe(true);
      expect(storeB.data.get('historyItem:ConcurrentAnime:false:false:false')).toContain(
        'ConcurrentAnime',
      );
    } finally {
      putGate.release?.();
      server.closeAllConnections?.();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await syncRouter.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('preserves history mutation timestamps recorded before SyncService.init() finishes', async () => {
    const creds = generateRoomCredentials();
    const store = createMemoryStorage({
      [SYNC_CONFIG_KEY]: JSON.stringify({
        roomId: creds.roomId,
        writeToken: creds.writeToken,
        masterKey: creds.masterKey,
        lastRevision: 1,
        lastSyncAt: 1_700_000_000_000,
        autoSync: false,
        scopes: { ...DEFAULT_SYNC_SCOPES },
        dirty: false,
        clockOffsetMs: 0,
      }),
      [SYNC_META_KEY]: JSON.stringify({
        historyUpdatedAt: { 'OldAnime|false|false|false': 1_700_000_000_000 },
        historyTombstones: {},
        historyClearedAllAt: 0,
        watchLaterUpdatedAt: {},
        watchLaterTombstones: {},
        watchLaterClearedAllAt: 0,
        searchUpdatedAt: {},
        searchTombstones: {},
        searchClearedAllAt: 0,
        settingsUpdatedAt: {},
      }),
    });

    const svc = new SyncServiceImpl();
    svc.configureForTest({ baseUrl: 'http://127.0.0.1:1/api/sync', storage: store });
    svc.recordHistoryMutation('EarlyAnime|false|false|false', false);
    await svc.init();

    expect(svc.getSnapshot().dirty).toBe(true);
    const persistedMeta = JSON.parse(store.data.get(SYNC_META_KEY) || '{}');
    expect(persistedMeta.historyUpdatedAt['OldAnime|false|false|false']).toBe(1_700_000_000_000);
    expect(persistedMeta.historyUpdatedAt['EarlyAnime|false|false|false']).toBeGreaterThan(0);
  });
});
