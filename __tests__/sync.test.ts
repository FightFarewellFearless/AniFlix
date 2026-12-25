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
} from '../src/utils/sync/syncMerge';
import { SyncServiceImpl, SyncStorageAdapter } from '../src/utils/sync/syncService';

// eslint-disable-next-line @typescript-eslint/no-var-requires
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
    const expectedPairingId =
      'cdae988910d30eba730f476bd6fb814f689556e70153bd35d413544b4aa2f19d';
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

    const tampered = expectedEnvelope.replace('AAECAwQFBgcICQoLDA0ODw==', 'AAECAwQFBgcICQoLDA0OEw==');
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

    local.sections.searchHistory.items['local only'] = { query: 'local only', updatedAt: 1_900_000 };
    remote.sections.searchHistory.items['remote keep'] = { query: 'remote keep', updatedAt: 1_800_000 };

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
});
