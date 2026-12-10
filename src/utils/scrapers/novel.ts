import CookieManager, { Cookies } from '@preeternal/react-native-cookie-manager';
import aniflixruntime from '@/misc/AniFlixRuntime';
import { setWebViewOpen } from '@utils/CFBypass';
import deviceUserAgent from '@utils/deviceUserAgent';
import { Buffer } from 'buffer';
import cheerio from 'cheerio';
import he from 'he';
import { runOnRuntimeAsync } from 'react-native-worklets';

export const __ALIAS = 'meionovels';
export const DOMAIN = __ALIAS + '.com';
export const BASE_URL = `https://${DOMAIN}`;

export let NovelCookie = '';

const DEFAULT_ACCEPT_LANGUAGE = 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7';

export function makeCookieString(cookies: Cookies) {
  return Object.entries(cookies)
    .map(([key, details]) => `${key}=${details.value}`)
    .join('; ');
}

export async function updateNovelCookie() {
  try {
    const cookies = await CookieManager.get(BASE_URL);
    NovelCookie = makeCookieString(cookies);
  } catch (e) {
    console.error('Failed to update novel cookies:', e);
  }
}

function getSetCookieList(headers: Headers): string[] {
  const headersWithGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headersWithGetSetCookie.getSetCookie === 'function') {
    return headersWithGetSetCookie.getSetCookie();
  }
  const raw = headers.get('set-cookie');
  return raw ? raw.split(/,(?=\s*[^;=,\s]+=)/) : [];
}

function mergeCookieStrings(existing: string, setCookies: string[]): string {
  const cookieMap = new Map<string, string>();
  const addPair = (pair: string) => {
    const trimmed = pair.trim();
    if (!trimmed) return;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) return;
    const name = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (name) {
      cookieMap.set(name, value);
    }
  };

  existing.split(';').forEach(addPair);
  setCookies.forEach(raw => addPair(raw.split(';')[0] ?? ''));

  return Array.from(cookieMap.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

function isCloudflareChallenge(status: number, text: string): boolean {
  const trimmed = text.trim();
  const isJson = trimmed.startsWith('{') || trimmed.startsWith('[');
  if (status === 403 && !isJson) {
    return true;
  }
  const lower = text.toLowerCase();
  return (
    lower.includes('<title>loading') ||
    text.includes('Just a moment...') ||
    text.includes('Tunggu sebentar...') ||
    text.includes('Attention Required! | Cloudflare')
  );
}

async function fetchNovelResponse(
  url: string,
  signal?: AbortSignal,
  opt?: Omit<RequestInit, 'headers'> & {
    headers?: Record<string, string>;
    autoCaptcha?: boolean;
  },
): Promise<{ text: string; cookies: string }> {
  if (!NovelCookie) {
    await updateNovelCookie();
  }

  const { autoCaptcha, headers, ...fetchOpt } = opt ?? {};

  const response = await fetch(url, {
    signal,
    ...fetchOpt,
    headers: {
      'User-Agent': deviceUserAgent,
      'Accept-Language': DEFAULT_ACCEPT_LANGUAGE,
      ...(NovelCookie ? { Cookie: NovelCookie } : {}),
      ...headers,
    },
  });

  const text = await response.text();

  if (isCloudflareChallenge(response.status, text)) {
    NovelCookie = '';
    if (autoCaptcha !== false) {
      setWebViewOpen.openWebViewCF(true, url);
    }
    throw new Error('Silahkan selesaikan captcha');
  }

  const cookies = mergeCookieStrings(NovelCookie, getSetCookieList(response.headers));
  if (cookies) {
    NovelCookie = cookies;
  }

  return { text, cookies };
}

async function fetchNovelPage(
  url: string,
  signal?: AbortSignal,
  opt?: Omit<RequestInit, 'headers'> & {
    headers?: Record<string, string>;
    autoCaptcha?: boolean;
  },
): Promise<string> {
  const { text } = await fetchNovelResponse(url, signal, opt);
  return text;
}

async function postNovelJson<T>(
  url: string,
  payload: unknown,
  csrfToken: string,
  referer: string,
  cookieHeader: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    signal,
    headers: {
      'User-Agent': deviceUserAgent,
      'Accept-Language': DEFAULT_ACCEPT_LANGUAGE,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: BASE_URL,
      Referer: referer,
      'X-CSRF-TOKEN': csrfToken,
      'X-Requested-With': 'XMLHttpRequest',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  if (!response.ok) {
    let message = `Request gagal (${response.status})`;
    try {
      const parsed = JSON.parse(text) as { pesan?: string; message?: string };
      if (parsed.pesan || parsed.message) {
        message = parsed.pesan || parsed.message || message;
      }
    } catch {}
    throw new Error(message);
  }

  return JSON.parse(text) as T;
}

function decodeChapterContent(payload: { k: string; p: [number, string][] }): string {
  const key = Buffer.from(payload.k, 'base64');
  return [...payload.p]
    .sort((a, b) => a[0] - b[0])
    .map(([offset, b64]) => {
      const chunk = Buffer.from(b64, 'base64');
      for (let i = 0; i < chunk.length; i++) {
        // eslint-disable-next-line no-bitwise
        chunk[i] ^= key[(i + offset) % key.length];
      }
      return chunk.toString('utf8');
    })
    .join('');
}

function extractCsrfToken(html: string): string {
  const match =
    html.match(/<meta[^>]*name=["']csrf-token["'][^>]*content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']csrf-token["']/i);
  return match?.[1] ? he.decode(match[1]) : '';
}

function extractChapterListConfig(
  html: string,
): { url: string; novel: number; token: string } | null {
  const match = html.match(/chapterList\(JSON\.parse\('([^']+)'\)\)/);
  if (!match?.[1]) return null;
  try {
    const decodedAttr = he.decode(match[1]);
    const unescapedJson = JSON.parse(`"${decodedAttr}"`) as string;
    return JSON.parse(unescapedJson) as { url: string; novel: number; token: string };
  } catch {
    return null;
  }
}

function extractReaderConfig(html: string): {
  chapterId: number;
  contentUrl: string;
  contentToken: string;
  prevUrl?: string;
  nextUrl?: string;
} {
  const chapterIdMatch = html.match(/chapterId:\s*(\d+)/);
  const contentUrlMatch = html.match(/contentUrl:\s*'([^']+)'/);
  const contentTokenMatch = html.match(/contentToken:\s*'([^']+)'/);
  const prevUrlMatch = html.match(/prevUrl:\s*(null|'([^']+)')/);
  const nextUrlMatch = html.match(/nextUrl:\s*(null|'([^']+)')/);

  const unescapeUrl = (raw?: string) => (raw ? he.decode(raw).replace(/\\\//g, '/') : undefined);

  return {
    chapterId: Number(chapterIdMatch?.[1] ?? 0),
    contentUrl: unescapeUrl(contentUrlMatch?.[1]) ?? '',
    contentToken: contentTokenMatch?.[1] ? he.decode(contentTokenMatch[1]) : '',
    prevUrl: unescapeUrl(prevUrlMatch?.[2]),
    nextUrl: unescapeUrl(nextUrlMatch?.[2]),
  };
}

export interface NovelLatestRelease {
  title: string;
  thumbnailUrl: string;
  type: string;
  detailUrl: string;
  latestChapter: string;
}
export async function getLatestNovelRelease(
  page = 1,
  signal?: AbortSignal,
  autoCaptcha = false,
): Promise<NovelLatestRelease[]> {
  const data = await fetchNovelPage(`${BASE_URL}/jelajahi?sort=terbaru&page=${page}`, signal, {
    autoCaptcha,
  });
  return await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data);

    return $('main article')
      .map((i, el) => {
        const item = $(el);
        const title = item.find('h3 a').first().text().trim();
        const detailUrl =
          item.find('h3 a').first().attr('href') ||
          item.find('a[href*="/novel/"]').first().attr('href') ||
          '';
        const thumbnailUrl = item.find('img').first().attr('src') || '';
        const type = item.find('div.relative > span').first().text().trim();
        const latestChapter = item.find('div.mt-auto > span').last().text().trim();
        return { title, thumbnailUrl, detailUrl, type, latestChapter };
      })
      .toArray();
  });
}

export interface NovelDetail {
  title: string;
  thumbnailUrl: string;
  synopsis: string;
  author: string;
  genres: string[];
  type: string;
  tags: string[];
  chapters: {
    chapter: string;
    chapterUrl: string;
    releaseDate: string;
  }[];
}
export async function getNovelDetail(
  url: string,
  signal?: AbortSignal,
  autoCaptcha = true,
): Promise<NovelDetail> {
  const { text: data, cookies } = await fetchNovelResponse(url, signal, { autoCaptcha });

  const csrfToken = extractCsrfToken(data);
  const chapterCfg = extractChapterListConfig(data);

  let chaptersHtml = '';
  if (chapterCfg?.url && chapterCfg.token && csrfToken) {
    const chaptersRes = await postNovelJson<{ html?: string }>(
      chapterCfg.url,
      { novel: chapterCfg.novel, token: chapterCfg.token, params: { urut: 'desc' } },
      csrfToken,
      url,
      cookies,
      signal,
    );
    chaptersHtml = chaptersRes.html ?? '';
  }

  return await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data);

    const title = $('main h1').first().text().trim();
    const thumbnailUrl =
      $('main img').first().attr('src') || $('meta[property="og:image"]').attr('content') || '';
    const synopsis =
      $('#sinopsis p')
        .map((_, p) => $(p).text().trim())
        .toArray()
        .filter(Boolean)
        .join('\n\n') || $('#sinopsis').text().trim();

    const author = $('main a[href*="/novel-author/"]')
      .map((_, a) => $(a).text().trim())
      .toArray()
      .join(', ');
    const genres = $('main a[href*="/novel-genre/"]')
      .map((_, a) => $(a).text().trim())
      .toArray();
    const tags = $('main a[href*="/novel-tag/"]')
      .map((_, a) => $(a).text().trim())
      .toArray();
    const type = $('main dl div')
      .filter((_, d) => $(d).find('dt').text().trim().toLowerCase() === 'tipe')
      .find('dd')
      .text()
      .trim();

    const $$ = cheerio.load(chaptersHtml);

    const chapters = $$('a[id^="ch-"]')
      .map((_, el) => {
        const item = $$(el);
        const chTitle = item.find('span').first().text().trim();
        const volContainer = item.closest('[id^="vol-"]');
        const volLabel = volContainer.length
          ? volContainer.prev('h3').find('button > span').first().text().trim() ||
            volContainer
              .prev('h3')
              .text()
              .match(/Volume\s+\S+/i)?.[0] ||
            ''
          : '';
        const chapter =
          volLabel && !chTitle.toLowerCase().includes(volLabel.toLowerCase())
            ? `${volLabel} - ${chTitle}`
            : chTitle;
        const chapterUrl = item.attr('href') || '';
        const releaseDate = item.find('time').first().text().trim();
        return { chapter, chapterUrl, releaseDate };
      })
      .toArray();

    return {
      title,
      thumbnailUrl,
      synopsis,
      author,
      type,
      genres,
      tags,
      chapters,
    };
  });
}

export interface NovelReading {
  title: string;
  chapter: string;
  htmlReading: string;
  thumbnailUrl: string;
  prev?: string;
  next?: string;
}
export async function getNovelReading(
  url: string,
  signal?: AbortSignal,
  autoCaptcha = true,
): Promise<NovelReading> {
  const { text: data, cookies } = await fetchNovelResponse(url, signal, { autoCaptcha });

  const csrfToken = extractCsrfToken(data);
  const readerCfg = extractReaderConfig(data);

  let decodedHtml = '';
  if (readerCfg.contentUrl && readerCfg.contentToken && csrfToken) {
    const contentRes = await postNovelJson<{ k: string; p: [number, string][] }>(
      readerCfg.contentUrl,
      { chapter: readerCfg.chapterId, token: readerCfg.contentToken },
      csrfToken,
      url,
      cookies,
      signal,
    );
    decodedHtml = decodeChapterContent(contentRes);
  }

  return await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data);
    const title =
      $('main .wrap b.text-fg').first().text().trim() || $('title').text().split('—')[0].trim();
    const chapter = $('main h1').first().text().trim();
    const htmlReading = he.decode(decodedHtml || $('.reader-body').html() || '');
    const thumbnailUrl = $('meta[property="og:image"]').attr('content') ?? '';
    return {
      title,
      chapter,
      htmlReading,
      thumbnailUrl,
      prev: readerCfg.prevUrl || undefined,
      next: readerCfg.nextUrl || undefined,
    };
  });
}

export interface NovelSearch {
  title: string;
  thumbnailUrl: string;
  detailUrl: string;
  latestChapter: string;
  authors: string;
  genres: string[];
  status: string;
  releaseYear: string;
}
export async function searchNovel(
  query: string,
  signal?: AbortSignal,
  autoCaptcha = true,
): Promise<NovelSearch[]> {
  const data = await fetchNovelPage(`${BASE_URL}/jelajahi?q=${encodeURIComponent(query)}`, signal, {
    autoCaptcha,
  });
  return await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data);

    return $('main article')
      .map((_, el) => {
        const item = $(el);
        const title = item.find('h3 a').first().text().trim();
        const thumbnailUrl = item.find('img').first().attr('src') || '';
        const detailUrl =
          item.find('h3 a').first().attr('href') ||
          item.find('a[href*="/novel/"]').first().attr('href') ||
          '';
        const latestChapter = item.find('div.relative > span').first().text().trim();
        const authors =
          item
            .find('h3')
            .nextAll('p')
            .map((__, p) => $(p).text().trim())
            .toArray()
            .find(text => text && !text.startsWith('Juga dikenal sebagai:')) ?? '';
        const genres = item
          .find('a[href*="/novel-genre/"]')
          .map((__, genreEl) => $(genreEl).text().trim())
          .toArray();
        const status = item.find('div.mt-auto > span').last().text().trim();
        return {
          title,
          thumbnailUrl,
          detailUrl,
          latestChapter,
          authors,
          genres,
          status,
          releaseYear: '',
        };
      })
      .toArray();
  });
}
