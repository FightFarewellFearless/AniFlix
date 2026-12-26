import { HistoryItemKey } from '@/types/databaseTarget';
import { HistoryAdditionalData, HistoryJSON } from '@/types/historyJSON';
import { RootStackNavigator } from '@/types/navigation';
import { DatabaseManager } from './DatabaseManager';
import { canonicalMediaKey } from './sync/syncMerge';
import { SyncService } from './sync/syncService';
import { ComicsReading } from './scrapers/comicsv2';
import { FilmDetail_Stream } from './scrapers/film';
import { KomikuReading } from './scrapers/komiku';
import { NovelReading } from './scrapers/novel';

async function setHistory(
  targetData:
    | RootStackNavigator['Video']['data']
    | ComicsReading
    | KomikuReading
    | FilmDetail_Stream
    | NovelReading,
  link: string,
  skipUpdateDate = false,
  additionalData: Partial<HistoryAdditionalData> | {} = {},
  isMovie?: boolean,
  isComics?: boolean,
  isNovel?: boolean,
) {
  const isFilm = 'type' in targetData && targetData.type === 'stream';
  let rawTitle: string;
  let episode: string | null;

  if (isNovel && 'chapter' in targetData) {
    episode = targetData.chapter;
    rawTitle = targetData.title;
  } else if (isComics && !('releaseDate' in targetData) && 'chapter' in targetData) {
    episode = (link.includes('softkomik') ? 'Chapter ' : '') + targetData.chapter;
    rawTitle = targetData.title;
  } else if (isFilm) {
    rawTitle = targetData.title;
    episode = targetData.episode
      ? `Season ${targetData.season} Episode ${targetData.episode}`
      : null;
  } else {
    const episodeIndex = targetData.title
      .toLowerCase()
      .lastIndexOf(isComics ? 'chapter' : 'episode');
    episode = episodeIndex < 0 ? null : targetData.title.slice(episodeIndex).trim();
    rawTitle = episodeIndex >= 0 ? targetData.title.slice(0, episodeIndex) : targetData.title;
  }

  const title = rawTitle.trim();
  if (!title) return;

  const normalizedIsNovel = isNovel === true;
  const normalizedIsComics = !normalizedIsNovel && isComics === true;
  const normalizedIsMovie = !normalizedIsNovel && !normalizedIsComics && isMovie === true;

  const dataKey =
    `historyItem:${title}:${normalizedIsComics}:${normalizedIsMovie}:${normalizedIsNovel}` as HistoryItemKey;
  const legacyDataKey =
    `historyItem:${title}:${normalizedIsComics}:${normalizedIsMovie}` as HistoryItemKey;
  const untrimmedDataKey =
    rawTitle !== title
      ? (`historyItem:${rawTitle}:${normalizedIsComics}:${normalizedIsMovie}:${normalizedIsNovel}` as HistoryItemKey)
      : null;

  await DatabaseManager.mutate(async tx => {
    let isDataExist = await tx.get(dataKey);
    let hasMigrated = false;
    const deleteKeys: string[] = [];
    const obsoleteOrderKeys = new Set<string>();

    if (!isDataExist && !normalizedIsNovel) {
      const legacyExist = await tx.get(legacyDataKey);
      if (legacyExist) {
        isDataExist = legacyExist;
        hasMigrated = true;
        deleteKeys.push(legacyDataKey);
        obsoleteOrderKeys.add(legacyDataKey);
      }
    }

    if (!isDataExist && untrimmedDataKey) {
      const untrimmedExist = await tx.get(untrimmedDataKey);
      if (untrimmedExist) {
        isDataExist = untrimmedExist;
        hasMigrated = true;
        deleteKeys.push(untrimmedDataKey);
        obsoleteOrderKeys.add(untrimmedDataKey);
      }
    }

    let historyData: Partial<HistoryJSON> = {};
    if (isDataExist) {
      try {
        const parsed = JSON.parse(isDataExist);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          historyData = parsed as Partial<HistoryJSON>;
        }
      } catch {
        historyData = {};
      }
    }

    const existingDate =
      typeof historyData.date === 'number' &&
      Number.isFinite(historyData.date) &&
      historyData.date > 0
        ? Math.trunc(historyData.date)
        : undefined;
    const nextDate = skipUpdateDate && existingDate !== undefined ? existingDate : Date.now();

    const safeAdditional =
      additionalData && typeof additionalData === 'object'
        ? (additionalData as Partial<HistoryAdditionalData>)
        : {};
    const resolution =
      typeof safeAdditional.resolution === 'string'
        ? safeAdditional.resolution
        : skipUpdateDate && typeof historyData.resolution === 'string'
          ? historyData.resolution
          : undefined;
    const lastDuration =
      typeof safeAdditional.lastDuration === 'number' &&
      Number.isFinite(safeAdditional.lastDuration) &&
      safeAdditional.lastDuration >= 0
        ? safeAdditional.lastDuration
        : undefined;

    const nextEntry: HistoryJSON = {
      ...(resolution !== undefined ? { resolution } : {}),
      ...(lastDuration !== undefined ? { lastDuration } : {}),
      title,
      episode: typeof episode === 'string' ? episode : null,
      link: typeof link === 'string' ? link : (historyData.link ?? ''),
      thumbnailUrl:
        typeof targetData.thumbnailUrl === 'string'
          ? targetData.thumbnailUrl
          : (historyData.thumbnailUrl ?? ''),
      date: nextDate,
      ...(isMovie !== undefined ? { isMovie } : {}),
      ...(isComics !== undefined ? { isComics } : {}),
      ...(isNovel !== undefined ? { isNovel } : {}),
    };

    const entries: Record<string, string> = {
      [dataKey]: JSON.stringify(nextEntry),
    };

    const needsOrderUpdate =
      !isDataExist || hasMigrated || !skipUpdateDate || existingDate === undefined;
    if (needsOrderUpdate) {
      let keyOrder: HistoryItemKey[] = [];
      try {
        const parsedOrder = JSON.parse((await tx.get('historyKeyCollectionsOrder')) ?? '[]');
        if (Array.isArray(parsedOrder)) {
          keyOrder = parsedOrder as HistoryItemKey[];
        }
      } catch {
        keyOrder = [];
      }

      if (obsoleteOrderKeys.size > 0) {
        keyOrder = keyOrder.filter(z => !obsoleteOrderKeys.has(z));
      }

      if (!skipUpdateDate) {
        const keyIndex = keyOrder.findIndex(z => z === dataKey);
        if (keyIndex !== -1) {
          keyOrder.splice(keyIndex, 1);
        }
        keyOrder.splice(0, 0, dataKey);
      } else if (!keyOrder.includes(dataKey)) {
        keyOrder.splice(0, 0, dataKey);
      }

      entries.historyKeyCollectionsOrder = JSON.stringify(keyOrder);
    }

    await tx.setBatch(entries, deleteKeys);

    // Record mutation before releasing the DB queue so an in-flight sync sees it atomically.
    const isProgressOnly = skipUpdateDate && existingDate !== undefined && !hasMigrated;
    SyncService.recordHistoryMutation(
      canonicalMediaKey({
        title,
        isComics: normalizedIsComics,
        isMovie: normalizedIsMovie,
        isNovel: normalizedIsNovel,
      }),
      isProgressOnly,
    );
  });
}

export default setHistory;
