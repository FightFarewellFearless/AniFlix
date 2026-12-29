import aniflixruntime from '@/misc/AniFlixRuntime';
import cheerio from 'cheerio';
import he from 'he';
import { ToastAndroid } from 'react-native';
import { runOnRuntimeAsync } from 'react-native-worklets';

import deviceUserAgent from '@utils/deviceUserAgent';

export const __ALIAS = 'komiku';
export const DOMAIN = __ALIAS + '.to';
export const THUMBNAIL_DOMAIN = `thumbnail.${__ALIAS}.to`;
const BASE_URL = `https://${DOMAIN}`;
const API_URL = `${BASE_URL}/api`;

interface KomikuApiNamedEntity {
  id?: number;
  name?: string;
  slug?: string;
}

interface KomikuApiThumbnail {
  width?: number;
  height?: number;
  variants?: Record<string, string | undefined>;
}

interface KomikuApiChapterSummary {
  id?: number;
  number: number;
  slug: string;
  published_at?: string | null;
  is_premium?: boolean;
  page_count?: number;
}

interface KomikuApiListItem {
  id?: number;
  slug: string;
  title: string;
  thumbnail?: KomikuApiThumbnail | null;
  status?: KomikuApiNamedEntity | null;
  genres?: KomikuApiNamedEntity[] | null;
  type?: KomikuApiNamedEntity | null;
  latest_chapter?: KomikuApiChapterSummary | null;
}

interface KomikuApiDetail extends KomikuApiListItem {
  alt_titles?: string[] | null;
  synopsis?: string | null;
  summary?: string | null;
  age_rating?: number | null;
  creator?: string | { name?: string | null } | null;
  fields?: Record<string, string | null | undefined> | null;
  terms?: {
    tema?: KomikuApiNamedEntity[] | null;
    tipe?: KomikuApiNamedEntity[] | null;
    status?: KomikuApiNamedEntity[] | null;
    genre?: KomikuApiNamedEntity[] | null;
  } | null;
}

interface KomikuApiListResponse {
  items?: KomikuApiListItem[];
}

interface KomikuApiDetailResponse {
  comic?: KomikuApiDetail;
}

interface KomikuApiChaptersResponse {
  redirect?: string | null;
  chapters?: KomikuApiChapterSummary[];
}

function normalizeUrl(url: string) {
  'worklet';
  if (url === '') return url;
  return url.startsWith('http') ? url : `${BASE_URL}${url}`;
}

function extractThumbnailUrl(thumbnail?: KomikuApiThumbnail | null): string {
  const variants = thumbnail?.variants;
  if (!variants) return '';
  for (const value of Object.values(variants)) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
  }
  return '';
}

function formatDate(isoDate?: string | null): string {
  if (!isoDate) return 'Data tidak tersedia';
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return 'Data tidak tersedia';
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

function mapType(typeName?: string | null): KomikuDetail['type'] {
  const normalized = typeName?.trim().toLowerCase();
  if (normalized === 'manga') return 'Manga';
  if (normalized === 'manhwa') return 'Manhwa';
  if (normalized === 'manhua') return 'Manhua';
  return 'Data tidak tersedia';
}

function mapListType(typeName?: string | null): LatestKomikuRelease['type'] {
  const mapped = mapType(typeName);
  return mapped === 'Data tidak tersedia' ? 'Manga' : mapped;
}

function mapStatus(statusName?: string | null): KomikuDetail['status'] {
  const normalized = statusName?.trim().toLowerCase();
  if (normalized === 'ongoing') return 'Ongoing';
  if (normalized === 'completed' || normalized === 'end' || normalized === 'tamat') {
    return 'End';
  }
  return 'Data tidak tersedia';
}

function extractMangaSlug(url: string): string | null {
  const match = url.match(/\/manga\/([^/?#]+)/i);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]).replace(/\/+$/, '').trim() || null;
  } catch {
    return match[1].replace(/\/+$/, '').trim() || null;
  }
}

export interface LatestKomikuRelease {
  title: string;
  thumbnailUrl: string;
  detailUrl: string;
  type: 'Manga' | 'Manhwa' | 'Manhua';
  latestChapter: string;
  concept: string;
  shortDescription: string;
  additionalInfo: string;
}
export async function getLatestKomikuReleases(
  page: number = 1,
  signal?: AbortSignal,
): Promise<LatestKomikuRelease[]> {
  const response = await fetch(`${API_URL}/comics?page=${page}`, {
    headers: { 'User-Agent': deviceUserAgent },
    signal,
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch latest komiku releases: ${response.status}`);
  }
  const json = (await response.json()) as KomikuApiListResponse;
  return (json.items ?? []).map(item => ({
    title: item.title,
    thumbnailUrl: extractThumbnailUrl(item.thumbnail),
    detailUrl: `${BASE_URL}/manga/${item.slug}`,
    type: mapListType(item.type?.name),
    latestChapter: item.latest_chapter ? `Chapter ${item.latest_chapter.number}` : '',
    concept: item.genres?.[0]?.name ?? '',
    shortDescription: item.genres?.map(g => g.name).join(', ') ?? '',
    additionalInfo: [
      item.status?.name,
      item.latest_chapter?.published_at ? formatDate(item.latest_chapter.published_at) : '',
    ]
      .filter(Boolean)
      .join(' | '),
  }));
}

export interface KomikuDetail {
  title: string;
  indonesianTitle: string;
  type: 'Manga' | 'Manhwa' | 'Manhua' | 'Data tidak tersedia';
  author: string;
  status: 'Ongoing' | 'End' | 'Data tidak tersedia';
  minAge: string;
  concept: string;
  readingDirection: string;
  thumbnailUrl: string;
  genres: string[];
  synopsis: string;
  chapters: {
    chapter: string;
    chapterUrl: string;
    releaseDate: string;
    views: string;
  }[];
}
export async function getKomikuDetailFromUrl(
  url: string,
  signal?: AbortSignal,
): Promise<KomikuDetail> {
  const headers = { 'User-Agent': deviceUserAgent };
  let slug = extractMangaSlug(url);
  let detailRes: Response | null = null;

  if (slug) {
    detailRes = await fetch(`${API_URL}/comics/${encodeURIComponent(slug)}`, {
      headers,
      signal,
    });
  }

  if (!slug || !detailRes || detailRes.status === 404) {
    const redirectRes = await fetch(url, { headers, signal });
    const resolvedSlug = extractMangaSlug(redirectRes.url);
    if (resolvedSlug) {
      slug = resolvedSlug;
      detailRes = await fetch(`${API_URL}/comics/${encodeURIComponent(slug)}`, {
        headers,
        signal,
      });
    }
  }

  if (!slug || !detailRes || !detailRes.ok) {
    throw new Error(`Failed to fetch komiku detail: ${detailRes?.status ?? 'invalid url'}`);
  }

  const chaptersRes = await fetch(`${API_URL}/comics/${encodeURIComponent(slug)}/chapters`, {
    headers,
    signal,
  });
  if (!chaptersRes.ok) {
    throw new Error(`Failed to fetch komiku chapters: ${chaptersRes.status}`);
  }

  const detailJson = (await detailRes.json()) as KomikuApiDetailResponse;
  const chaptersJson = (await chaptersRes.json()) as KomikuApiChaptersResponse;
  const comic = detailJson.comic;
  if (!comic) {
    throw new Error('Failed to fetch komiku detail: empty comic payload');
  }

  const rawAuthor =
    (typeof comic.creator === 'string' ? comic.creator : comic.creator?.name) ??
    comic.fields?.author ??
    comic.fields?.pengarang;
  const author = rawAuthor?.trim() || 'Data tidak tersedia';
  const concept =
    comic.terms?.tema
      ?.map(t => t.name)
      .filter(Boolean)
      .join(', ') || 'Data tidak tersedia';
  const genres = (comic.genres ?? comic.terms?.genre ?? [])
    .map(g => g.name ?? '')
    .filter(name => name !== '');
  const chapters = [...(chaptersJson.chapters ?? [])].reverse().map(ch => ({
    chapter: `Chapter ${ch.number}`,
    chapterUrl: `${BASE_URL}/${comic.slug}-${ch.slug}`,
    releaseDate: formatDate(ch.published_at),
    views: '',
  }));

  return {
    title: he.decode(comic.title || 'Data tidak tersedia'),
    indonesianTitle: comic.alt_titles?.[0] ? he.decode(comic.alt_titles[0]) : 'Data tidak tersedia',
    type: mapType(comic.type?.name ?? comic.terms?.tipe?.[0]?.name),
    author,
    status: mapStatus(comic.status?.name ?? comic.terms?.status?.[0]?.name),
    minAge:
      comic.age_rating && comic.age_rating > 0 ? `${comic.age_rating}+` : 'Data tidak tersedia',
    concept,
    readingDirection: 'Data tidak tersedia',
    thumbnailUrl: extractThumbnailUrl(comic.thumbnail),
    genres,
    synopsis: (comic.synopsis || comic.summary || '').trim(),
    chapters,
  };
}

export interface KomikuReading {
  title: string;
  chapter: string;
  thumbnailUrl: string;
  releaseDate: string;
  comicImages: string[];
  nextChapter: string | undefined;
  prevChapter: string | undefined;
}
export async function getKomikuReading(url: string, signal?: AbortSignal): Promise<KomikuReading> {
  const response = await fetch(url, { signal, headers: { 'User-Agent': deviceUserAgent } });
  if (!response.ok) {
    throw new Error(`Failed to fetch komiku chapter: ${response.status}`);
  }
  const data = await response.text();
  const res = await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data);

    let comicIssue: {
      name?: string;
      issueNumber?: string | number;
      image?: string;
    } | null = null;
    $('script[type="application/ld+json"]').each((_i, el) => {
      if (comicIssue) return;
      const raw = $(el).html();
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed['@type'] === 'ComicIssue') {
          comicIssue = parsed;
        }
      } catch {
        // Ignore malformed JSON-LD blocks
      }
    });

    const issue = comicIssue as {
      name?: string;
      issueNumber?: string | number;
      image?: string;
    } | null;

    const titleRaw = $('h1').first().text().trim() || issue?.name || 'Data tidak tersedia';
    const title = he.decode(titleRaw);
    const chapter =
      issue?.issueNumber != null
        ? `Chapter ${issue.issueNumber}`
        : title.match(/Chapter\s+[\d.]+/i)?.[0] || 'Data tidak tersedia';
    const thumbnailUrl =
      issue?.image ||
      $('meta[property="og:image"]').attr('content') ||
      $('.chapter-cover img').first().attr('src') ||
      '';
    const failedThumbnail = !thumbnailUrl;
    const releaseDate = $('time').first().text().trim() || 'Data tidak tersedia';
    const comicImages = $('div[data-reader] section[data-chapter] img')
      .map((_i, el) => $(el).attr('src') || $(el).attr('data-src') || '')
      .toArray()
      .filter(Boolean);
    const nextChapter = normalizeUrl($('a[rel="next"]').first().attr('href') ?? '');
    const prevChapter = normalizeUrl($('a[rel="prev"]').first().attr('href') ?? '');

    return {
      title,
      chapter,
      thumbnailUrl,
      failedThumbnail,
      releaseDate,
      comicImages,
      nextChapter: nextChapter === '' ? undefined : nextChapter,
      prevChapter: prevChapter === '' ? undefined : prevChapter,
    };
  });

  if (res.failedThumbnail) {
    ToastAndroid.show('Gagal mendapatkan url thumbnail', ToastAndroid.SHORT);
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { failedThumbnail, ...reading } = res;
  return reading;
}

export interface KomikuSearch {
  title: string;
  thumbnailUrl: string;
  detailUrl: string;
  type: 'Manga' | 'Manhwa' | 'Manhua';
  latestChapter: string;
  concept: string;
  additionalInfo: string;
}
export async function komikuSearch(query: string, signal?: AbortSignal): Promise<KomikuSearch[]> {
  const response = await fetch(`${API_URL}/search?q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': deviceUserAgent },
    signal,
  });
  if (!response.ok) {
    throw new Error(`Failed to search komiku: ${response.status}`);
  }
  const json = (await response.json()) as KomikuApiListResponse;
  return (json.items ?? []).map(item => ({
    title: item.title,
    thumbnailUrl: extractThumbnailUrl(item.thumbnail),
    detailUrl: `${BASE_URL}/manga/${item.slug}`,
    type: mapListType(item.type?.name),
    latestChapter: item.latest_chapter ? `Chapter ${item.latest_chapter.number}` : '',
    concept: item.genres?.[0]?.name ?? '',
    additionalInfo: [
      item.status?.name,
      item.latest_chapter?.published_at ? formatDate(item.latest_chapter.published_at) : '',
    ]
      .filter(Boolean)
      .join(' | '),
  }));
}
