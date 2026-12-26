const mockStore = new Map<string, string>();
const mockWriteState = {
  activeWriteOps: 0,
  maxConcurrentWriteOps: 0,
};

function mockTrackWrite<T>(fn: () => Promise<T>): Promise<T> {
  mockWriteState.activeWriteOps++;
  if (mockWriteState.activeWriteOps > mockWriteState.maxConcurrentWriteOps) {
    mockWriteState.maxConcurrentWriteOps = mockWriteState.activeWriteOps;
  }
  return fn().finally(() => {
    mockWriteState.activeWriteOps--;
  });
}

jest.mock('expo', () => ({
  EventEmitter: class {
    private listeners = new Map<string, Set<(...args: any[]) => void>>();
    addListener(event: string, cb: (...args: any[]) => void) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set());
      this.listeners.get(event)!.add(cb);
      return {
        remove: () => this.listeners.get(event)?.delete(cb),
      };
    }
    emit(event: string, ...args: any[]) {
      for (const cb of this.listeners.get(event) ?? []) cb(...args);
    }
  },
}));

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: jest.fn(),
}));

jest.mock('react-native', () => ({
  Appearance: { setColorScheme: jest.fn() },
}));

jest.mock('expo-sqlite/kv-store', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => (mockStore.has(key) ? mockStore.get(key)! : null)),
    getItemSync: jest.fn((key: string) => (mockStore.has(key) ? mockStore.get(key)! : null)),
    getAllKeys: jest.fn(async () => Array.from(mockStore.keys())),
    getAllKeysSync: jest.fn(() => Array.from(mockStore.keys())),
    setItem: jest.fn((key: string, value: string) =>
      mockTrackWrite(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        mockStore.set(key, value);
      }),
    ),
    removeItem: jest.fn((key: string) =>
      mockTrackWrite(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        mockStore.delete(key);
      }),
    ),
    multiGet: jest.fn(async (keys: string[]) =>
      keys.map(k => [k, mockStore.has(k) ? mockStore.get(k)! : null] as [string, string | null]),
    ),
    multiSet: jest.fn((pairs: [string, string][]) =>
      mockTrackWrite(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        for (const [k, v] of pairs) mockStore.set(k, v);
      }),
    ),
    multiRemove: jest.fn((keys: string[]) =>
      mockTrackWrite(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        for (const k of keys) mockStore.delete(k);
      }),
    ),
  },
}));

import SQLiteKV from 'expo-sqlite/kv-store';
import { DatabaseManager } from '../src/utils/DatabaseManager';
import setHistory from '../src/utils/historyControl';
import { SyncService } from '../src/utils/sync/syncService';

describe('DatabaseManager serialization & historyControl invariants', () => {
  beforeEach(() => {
    mockStore.clear();
    mockStore.set('historyKeyCollectionsOrder', '[]');
    mockWriteState.activeWriteOps = 0;
    mockWriteState.maxConcurrentWriteOps = 0;
  });

  test('never writes missing date when skipUpdateDate=true and existing row is absent or corrupted', async () => {
    const mockAnime = {
      title: 'Solo Leveling Episode 7',
      thumbnailUrl: 'https://img.example/sl.jpg',
    } as any;

    // 1) Row does not exist at all when progress-only update fires.
    await setHistory(mockAnime, 'https://example.com/sl-7', true, { lastDuration: 185 });

    const key = 'historyItem:Solo Leveling:false:false:false';
    const saved = JSON.parse(mockStore.get(key) || '{}');
    expect(typeof saved.date).toBe('number');
    expect(saved.date).toBeGreaterThan(0);
    expect(saved.lastDuration).toBe(185);
    expect(JSON.parse(mockStore.get('historyKeyCollectionsOrder') || '[]')).toContain(key);

    // 2) Existing row is corrupted (missing date field) when progress-only update fires.
    mockStore.set(
      key,
      JSON.stringify({
        title: 'Solo Leveling',
        episode: 'Episode 7',
        link: 'https://example.com/sl-7',
        thumbnailUrl: 'https://img.example/sl.jpg',
        lastDuration: 185,
      }),
    );
    await setHistory(mockAnime, 'https://example.com/sl-7', true, { lastDuration: 240 });

    const repaired = JSON.parse(mockStore.get(key) || '{}');
    expect(typeof repaired.date).toBe('number');
    expect(repaired.date).toBeGreaterThan(0);
    expect(repaired.lastDuration).toBe(240);
  });

  test('serializes concurrent setHistory and DatabaseManager.setBatch writes with zero overlap', async () => {
    const spy = jest.spyOn(SyncService, 'recordHistoryMutation').mockImplementation(() => {
      // Simulate SyncService.persistState() calling DatabaseManager.setBatch concurrently.
      DatabaseManager.setBatch({
        IGNORE_DEFAULT_DB_sync_meta: JSON.stringify({ ts: Date.now() }),
      }).catch(() => {});
    });

    try {
      const mockAnime = {
        title: 'Dandadan Episode 1',
        thumbnailUrl: 'https://img.example/d.jpg',
      } as any;

      // Fire initial history write and immediate progress write concurrently.
      await Promise.all([
        setHistory(mockAnime, 'https://example.com/d-1', false, { resolution: '720p' }),
        setHistory(mockAnime, 'https://example.com/d-1', true, { lastDuration: 42 }),
      ]);
      await DatabaseManager.flush();

      // DatabaseManager write queue must prevent any overlapping SQLite writes and never open second connections.
      expect(mockWriteState.maxConcurrentWriteOps).toBe(1);
      expect(SQLiteKV.multiSet).not.toHaveBeenCalled();
      expect(SQLiteKV.multiRemove).not.toHaveBeenCalled();

      const saved = JSON.parse(mockStore.get('historyItem:Dandadan:false:false:false') || '{}');
      expect(typeof saved.date).toBe('number');
      expect(saved.date).toBeGreaterThan(0);
      expect(saved.lastDuration).toBe(42);
      expect(saved.resolution).toBe('720p');
    } finally {
      spy.mockRestore();
    }
  });

  test('migrates legacy 3-colon key atomically and trims untrimmed titles', async () => {
    mockStore.set('historyKeyCollectionsOrder', JSON.stringify(['historyItem:Bleach:false:false']));
    mockStore.set(
      'historyItem:Bleach:false:false',
      JSON.stringify({
        title: 'Bleach',
        episode: 'Episode 1',
        link: 'https://example.com/b-1',
        thumbnailUrl: 'https://img.example/b.jpg',
        date: 1_700_000_000_000,
      }),
    );

    const mockAnime = {
      title: 'Bleach Episode 1',
      thumbnailUrl: 'https://img.example/b.jpg',
    } as any;

    await setHistory(mockAnime, 'https://example.com/b-1', true, { lastDuration: 90 });

    expect(mockStore.has('historyItem:Bleach:false:false')).toBe(false);
    const migrated = JSON.parse(mockStore.get('historyItem:Bleach:false:false:false') || '{}');
    expect(migrated.date).toBe(1_700_000_000_000);
    expect(migrated.lastDuration).toBe(90);
    expect(JSON.parse(mockStore.get('historyKeyCollectionsOrder') || '[]')).toEqual([
      'historyItem:Bleach:false:false:false',
    ]);
  });
});
