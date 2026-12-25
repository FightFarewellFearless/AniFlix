import { useFocusEffect } from '@react-navigation/native';
import { EventEmitter } from 'expo';
import SQLiteKV from 'expo-sqlite/kv-store';
import { useCallback, useRef, useState } from 'react';

import { HistoryItemKey, SetDatabaseTarget } from '@/types/databaseTarget';
import { HistoryJSON } from '@/types/historyJSON';

export type DataKey = SetDatabaseTarget | HistoryItemKey;

export type AppDatabase = Omit<
  Record<SetDatabaseTarget | 'history', string>,
  'historyKeyCollectionsOrder'
>;

export class DatabaseManager {
  static #event = new EventEmitter<Record<string, (value: string) => void>>();

  static async set(key: string, value: string) {
    await SQLiteKV.setItem(key, value);
    this.#event.emit('valueChanged', key);
  }
  static setSync(key: DataKey, value: string) {
    SQLiteKV.setItemSync(key, value);
    this.#event.emit('valueChanged', key);
  }
  static get(key: DataKey) {
    return SQLiteKV.getItem(key);
  }
  static getSync(key: DataKey) {
    return SQLiteKV.getItemSync(key);
  }
  static getAllKeys() {
    return SQLiteKV.getAllKeys();
  }
  static getAllKeysSync() {
    return SQLiteKV.getAllKeysSync();
  }
  static async delete(key: string) {
    await SQLiteKV.removeItem(key);
    this.#event.emit('valueChanged', key);
  }
  static deleteSync(key: DataKey) {
    SQLiteKV.removeItemSync(key);
    this.#event.emit('valueChanged', key);
  }

  static async getRaw(key: string): Promise<string | null> {
    return SQLiteKV.getItem(key);
  }
  static getRawSync(key: string): string | null {
    return SQLiteKV.getItemSync(key);
  }

  /**
   * Diffs against current stored values and writes only changed entries before removing deleted
   * keys, reducing eMMC/UFS writes and keeping historyKeyCollectionsOrder consistent on crashes.
   */
  static async setBatch(entries: Record<string, string>, deleteKeys: string[] = []) {
    const keys = Object.keys(entries);
    let changedPairs: [string, string][] = [];
    if (keys.length > 0) {
      const existingRows = await SQLiteKV.multiGet(keys);
      const existingMap = new Map<string, string | null>(existingRows);
      changedPairs = keys
        .filter(key => existingMap.get(key) !== entries[key])
        .map(key => [key, entries[key]] as [string, string]);
    }
    const orderedPairs = changedPairs.sort(([a], [b]) => {
      if (a === 'historyKeyCollectionsOrder') return 1;
      if (b === 'historyKeyCollectionsOrder') return -1;
      return 0;
    });
    if (orderedPairs.length > 0) {
      await SQLiteKV.multiSet(orderedPairs);
    }
    if (deleteKeys.length > 0) {
      await SQLiteKV.multiRemove(deleteKeys);
    }
    for (const [key] of orderedPairs) {
      this.#event.emit('valueChanged', key);
    }
    for (const key of deleteKeys) {
      this.#event.emit('valueChanged', key);
    }
  }

  static async getDataForBackup(): Promise<AppDatabase> {
    const historyKeyOrder: HistoryItemKey[] = JSON.parse(
      (await this.get('historyKeyCollectionsOrder')) ?? '[]',
    );
    const history = await toOldHistoryStructure(historyKeyOrder);

    return {
      audioMixingMode: (await this.get('audioMixingMode'))!,
      colorScheme: (await this.get('colorScheme'))!,
      enableBatteryTimeInfo: (await this.get('enableBatteryTimeInfo'))!,
      enableNowPlayingNotification: (await this.get('enableNowPlayingNotification'))!,
      history: JSON.stringify(history),
      searchHistory: (await this.get('searchHistory'))!,
      watchLater: (await this.get('watchLater'))!,
    };
  }

  static listenOnValueChanged(callback: (key: string) => void) {
    return this.#event.addListener('valueChanged', callback);
  }
}

export function useKeyValueIfFocused(key: DataKey) {
  const [value, setValue] = useState(() => DatabaseManager.getSync(key));
  useFocusEffect(
    useCallback(() => {
      setValue(DatabaseManager.getSync(key));
      const listener = DatabaseManager.listenOnValueChanged(async changeKey => {
        if (key === changeKey) {
          setValue(await DatabaseManager.get(key));
        }
      });

      return () => listener.remove();
    }, [key]),
  );
  return value;
}
export function useModifiedKeyValueIfFocused<T>(
  key: DataKey,
  modifyValueFunc: (value: string) => T,
) {
  const value = useKeyValueIfFocused(key);
  const [modifiedValue, setModifiedValue] = useState(() => modifyValueFunc(value!));
  const modifyFuncRef = useRef(modifyValueFunc);
  modifyFuncRef.current = modifyValueFunc;
  useFocusEffect(
    useCallback(() => {
      setModifiedValue(modifyFuncRef.current(value!));
    }, [value]),
  );
  return modifiedValue;
}

export function toNewHistoryStructure(oldHistory: HistoryJSON[]): {
  keyCollectionsOrder: HistoryItemKey[];
  newHistory: { key: HistoryItemKey; data: HistoryJSON }[];
} {
  return {
    keyCollectionsOrder: oldHistory.map(
      x =>
        `historyItem:${x.title.trim()}:${x.isComics ?? 'false'}:${x.isMovie ?? 'false'}:${x.isNovel ?? 'false'}` as const,
    ),
    newHistory: oldHistory.map(x => ({
      key: `historyItem:${x.title.trim()}:${x.isComics ?? 'false'}:${x.isMovie ?? 'false'}:${x.isNovel ?? 'false'}`,
      data: x,
    })),
  };
}
export async function toOldHistoryStructure(keyCollectionsOrder: HistoryItemKey[]) {
  const history: HistoryJSON[] = [];
  for (const key of keyCollectionsOrder) {
    const data = await DatabaseManager.get(key);
    if (!data) continue;
    const dataJson = JSON.parse(data) as HistoryJSON;
    history.push(dataJson);
  }
  return history;
}
export async function DANGER_MIGRATE_OLD_HISTORY(oldHistoryString: HistoryJSON[]) {
  const newHistory = toNewHistoryStructure(oldHistoryString);
  await DatabaseManager.set(
    'historyKeyCollectionsOrder',
    JSON.stringify(newHistory.keyCollectionsOrder),
  );
  for (const data of newHistory.newHistory) {
    await DatabaseManager.set(data.key, JSON.stringify(data.data));
  }
}
