import aniflixruntime from '@/misc/AniFlixRuntime';
import deviceUserAgent from '@utils/deviceUserAgent';
import cheerio from 'cheerio';
import { runOnRuntimeAsync } from 'react-native-worklets';

export const __ALIAS = 'komikindo';
export const DOMAIN = 's1.' + __ALIAS + '.ceo';
const BASE_URL = `https://${DOMAIN}`;

function normalizeUrl(url: string | undefined): string {
  'worklet';
  if (!url) return '';
  return url.startsWith('http') ? url : `${BASE_URL}${url}`;
}

export interface LatestComicsRelease2 {
  title: string;
  thumbnailUrl: string;
  detailUrl: string;
  type: 'Manga' | 'Manhwa' | 'Manhua';
  latestChapter: string;
  updatedAt: string;
}

export interface ComicsDetail2 {
  title: string;
  altTitle: string;
  type: 'Manga' | 'Manhwa' | 'Manhua';
  author: string | null;
  status: 'Ongoing' | 'Tamat';
  thumbnailUrl: string;
  genres: string[];
  synopsis: string;
  chapters: {
    chapter: string;
    chapterUrl: string;
  }[];
}

export interface ComicsReading2 {
  title: string;
  chapter: string;
  thumbnailUrl: string;
  comicImages: string[];
  nextChapter: string | undefined;
  prevChapter: string | undefined;
}

export interface ComicsSearch2 {
  title: string;
  thumbnailUrl: string;
  detailUrl: string;
  type: 'Manga' | 'Manhwa' | 'Manhua';
  latestChapter: string;
  status: string;
  additionalInfo: string;
}

export async function getLatestComicsReleases2(
  page: number = 1,
  signal?: AbortSignal,
): Promise<LatestComicsRelease2[]> {
  const url = page === 1 ? `${BASE_URL}/komik-terbaru/` : `${BASE_URL}/komik-terbaru/page/${page}/`;

  const response = await fetch(url, {
    headers: { 'User-Agent': deviceUserAgent },
    signal,
  });

  const data = await response.text();
  return await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data, {
      xmlMode: true,
    });
    const results: LatestComicsRelease2[] = [];

    $('article.k3-card').each((i, el) => {
      const $el = $(el);

      const title = $el.find('.k3-copy h3 a').text().trim();
      const detailUrl =
        $el.find('a.k3-picture').attr('href') || $el.find('.k3-copy h3 a').attr('href') || '';

      let thumbnailUrl = $el.find('.k3-pic img').attr('src') || '';
      if (!thumbnailUrl || thumbnailUrl.includes('data:image')) {
        thumbnailUrl = $el.find('.k3-pic img').attr('data-src') || '';
      }

      const typeRaw = ($el.attr('data-kind') || $el.find('.k3-pill').text() || '').toLowerCase();
      let type: 'Manga' | 'Manhwa' | 'Manhua' = 'Manga';
      if (typeRaw.includes('manhwa')) type = 'Manhwa';
      else if (typeRaw.includes('manhua')) type = 'Manhua';

      const latestChapter = $el.find('.k3-by a.k3-ch').text().trim();
      const updatedAt = $el.find('.k3-by .k3-time').text().trim();

      results.push({
        title,
        thumbnailUrl: normalizeUrl(thumbnailUrl),
        detailUrl: normalizeUrl(detailUrl),
        type,
        latestChapter,
        updatedAt,
      });
    });

    return results;
  });
}

export async function getComicsDetailFromUrl2(
  url: string,
  signal?: AbortSignal,
): Promise<ComicsDetail2> {
  const response = await fetch(url, {
    headers: { 'User-Agent': deviceUserAgent },
    signal,
  });

  const data = await response.text();
  return await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data, {
      xmlMode: true,
    });

    const infoRoot = $('.ks-profile');

    const title = infoRoot
      .find('.entry-title')
      .text()
      .replace(/^Komik\s+/i, '')
      .trim();

    const altTitle = $('.ks-facts span')
      .filter((_, el) => $(el).text().includes('Judul Alternatif:'))
      .text()
      .replace('Judul Alternatif:', '')
      .trim();

    const statusRaw =
      infoRoot.find('.ks-status').text().trim() ||
      $('.ks-facts span')
        .filter((_, el) => $(el).text().includes('Status:'))
        .text()
        .replace('Status:', '')
        .trim();
    const statusLower = statusRaw.toLowerCase();
    const status = statusLower === 'berjalan' || statusLower === 'ongoing' ? 'Ongoing' : 'Tamat';

    const author =
      infoRoot.find('.ks-credits').text().trim() ||
      $('.ks-facts span')
        .filter((_, el) => $(el).text().includes('Pengarang:'))
        .text()
        .replace('Pengarang:', '')
        .trim() ||
      null;

    const typeRaw =
      infoRoot.find('.ks-kicker a').first().text().trim() ||
      $('.ks-facts span')
        .filter((_, el) => $(el).text().includes('Jenis Komik:'))
        .find('a')
        .text()
        .trim();

    let type: 'Manga' | 'Manhwa' | 'Manhua' = 'Manga';
    if (typeRaw.toLowerCase() === 'manhwa') type = 'Manhwa';
    if (typeRaw.toLowerCase() === 'manhua') type = 'Manhua';

    let thumbnailUrl =
      infoRoot.find('.ks-volume img').attr('src') ||
      infoRoot.find('.ks-cover img').attr('src') ||
      '';
    if (!thumbnailUrl || thumbnailUrl.includes('data:image')) {
      thumbnailUrl =
        infoRoot.find('.ks-volume img').attr('data-src') ||
        infoRoot.find('.ks-cover img').attr('data-src') ||
        '';
    }

    const genresSet: Set<string> = new Set();
    infoRoot.find('.ks-genres a').each((_, el) => {
      const text = $(el).text().trim();
      if (text) genresSet.add(text);
    });
    $('.ks-facts span')
      .filter((_, el) => {
        const text = $(el).text();
        return text.includes('Tema:') || text.includes('Konten:');
      })
      .find('a')
      .each((_, el) => {
        const text = $(el).text().trim();
        if (text) genresSet.add(text);
      });
    const genres = Array.from(genresSet);

    const synopsis =
      $('#sinopsis p').text().trim().replace(/\s+/g, ' ') ||
      infoRoot.find('.ks-intro p').text().trim().replace(/\s+/g, ' ');

    const chapters: { chapter: string; chapterUrl: string }[] = [];
    $('#chapter_list ul li').each((_, el) => {
      const $el = $(el);
      const link = $el.find('.lchx a');
      const chapterTitle = link
        .text()
        .replace(/\s+/g, ' ')
        .replace(/\s+UP$/i, '')
        .trim();
      const chapterUrl = link.attr('href') || '';

      if (chapterTitle && chapterUrl) {
        chapters.push({
          chapter: chapterTitle,
          chapterUrl: normalizeUrl(chapterUrl),
        });
      }
    });

    return {
      title,
      altTitle,
      type,
      author,
      status,
      thumbnailUrl: normalizeUrl(thumbnailUrl),
      genres,
      synopsis,
      chapters,
    };
  });
}

export async function getComicsReading2(
  url: string,
  signal?: AbortSignal,
): Promise<ComicsReading2> {
  const response = await fetch(url, {
    headers: { 'User-Agent': deviceUserAgent },
    signal,
  });

  const data = await response.text();
  const parsed = await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data, {
      xmlMode: true,
    });

    const rawTitle = $('.entry-title')
      .text()
      .replace(/^Komik\s+/i, '')
      .trim();
    let title = rawTitle;
    let chapter = '';
    const chapterMatch = rawTitle.match(/(.*?)\s+(Chapter\s+[\d\.]+.*)$/i);
    if (chapterMatch) {
      title = chapterMatch[1].trim();
      chapter = chapterMatch[2].trim();
    } else {
      chapter = 'Unknown';
    }

    const comicImages: string[] = [];
    $('#chimg-auh img').each((_, el) => {
      const $el = $(el);
      let src = $el.attr('src');

      if (!src || src.includes('data:image')) {
        src = $el.attr('data-src');
      }

      if (src) {
        comicImages.push(src.trim());
      }
    });

    const navRoot = $('.navig .nextprev').first();
    const prevLink = navRoot.find('a[rel="prev"]').attr('href') || undefined;
    const nextLink = navRoot.find('a[rel="next"]').attr('href') || undefined;
    const listLink = navRoot.find('a:has(.daftarch)').attr('href') || null;

    let thumbnailUrl =
      $('.thumb img').first().attr('src') || $('.infoanime .thumb img').attr('src') || '';

    return {
      title,
      chapter,
      thumbnailUrl: normalizeUrl(thumbnailUrl),
      comicImages,
      nextLink,
      prevLink,
      listLink,
    };
  });

  let thumbnailUrl = parsed.thumbnailUrl;
  if ((!thumbnailUrl || thumbnailUrl === '') && parsed.listLink) {
    try {
      const parentUrl = parsed.listLink.startsWith('http')
        ? parsed.listLink
        : `${BASE_URL}${parsed.listLink}`;
      const parentResponse = await fetch(parentUrl, {
        headers: { 'User-Agent': deviceUserAgent },
        signal,
      });
      const parentData = await parentResponse.text();
      thumbnailUrl = await runOnRuntimeAsync(aniflixruntime, () => {
        'worklet';
        const $parent = cheerio.load(parentData, {
          xmlMode: true,
        });
        const thumb =
          $parent('.ks-volume img').attr('src') || $parent('.thumb img').attr('src') || '';
        return thumb ? (thumb.startsWith('http') ? thumb : `${BASE_URL}${thumb}`) : '';
      });
    } catch (error) {
      console.error('Failed to fetch parent thumbnail:', error);
    }
  }

  if (signal?.aborted) throw new Error('canceled');

  return {
    title: parsed.title,
    chapter: parsed.chapter,
    thumbnailUrl,
    comicImages: parsed.comicImages,
    nextChapter: parsed.nextLink
      ? parsed.nextLink.startsWith('http')
        ? parsed.nextLink
        : `${BASE_URL}${parsed.nextLink}`
      : undefined,
    prevChapter: parsed.prevLink
      ? parsed.prevLink.startsWith('http')
        ? parsed.prevLink
        : `${BASE_URL}${parsed.prevLink}`
      : undefined,
  };
}

export async function comicsSearch2(query: string, signal?: AbortSignal): Promise<ComicsSearch2[]> {
  const url = `${BASE_URL}/?s=${encodeURIComponent(query)}`;

  const response = await fetch(url, {
    headers: { 'User-Agent': deviceUserAgent },
    signal,
  });

  const data = await response.text();
  return await runOnRuntimeAsync(aniflixruntime, () => {
    'worklet';
    const $ = cheerio.load(data, {
      xmlMode: true,
    });
    const results: ComicsSearch2[] = [];

    $('article.k3-card').each((i, el) => {
      const $el = $(el);

      const title = $el.find('.k3-copy h3 a').text().trim();
      const detailUrl =
        $el.find('a.k3-picture').attr('href') || $el.find('.k3-copy h3 a').attr('href') || '';

      let thumbnailUrl = $el.find('.k3-pic img').attr('src') || '';
      if (!thumbnailUrl || thumbnailUrl.includes('data:image')) {
        thumbnailUrl = $el.find('.k3-pic img').attr('data-src') || '';
      }

      const typeRaw = ($el.attr('data-kind') || $el.find('.k3-pill').text() || '').toLowerCase();
      let type: 'Manga' | 'Manhwa' | 'Manhua' = 'Manga';
      if (typeRaw.includes('manhwa')) type = 'Manhwa';
      else if (typeRaw.includes('manhua')) type = 'Manhua';

      const rating = $el.find('.k3-score').text().trim();
      const status = $el.find('.k3-kind').text().split('·')[0].trim() || 'Unknown';
      const latestChapter = $el.find('.k3-by a.k3-ch').text().trim();
      const additionalInfo = rating ? `Rating: ${rating}` : '';

      results.push({
        title,
        thumbnailUrl: normalizeUrl(thumbnailUrl),
        detailUrl: normalizeUrl(detailUrl),
        type,
        latestChapter,
        status,
        additionalInfo,
      });
    });

    return results;
  });
}
