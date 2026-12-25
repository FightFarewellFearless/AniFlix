import { Datum, Datum2, HomepageApiResponse } from './filmTypes/homepage';
import { LatestMoviesResponse } from './filmTypes/latestMovies';

import { Buffer } from 'buffer';
import CryptoJS from 'crypto-js';
import { fetch as expoFetch } from 'expo/fetch';
import SQLiteKV from 'expo-sqlite/kv-store';

import CookieManager, { type Cookies } from '@preeternal/react-native-cookie-manager';
import deviceUserAgent, { userAgentSEC } from '@utils/deviceUserAgent';
import React from 'react';
import { IncomingMessage, ServerResponse } from 'react-native-nitro-http-server';
import { setWebViewOpen } from '../CFBypass';
import { turnstileSolver } from '@utils/turnstile';
import { ClaimApi } from './filmTypes/claimApi';
import { LatestSeriesResponse } from './filmTypes/latestSeries';
import { FilmMovieDetailsResponse } from './filmTypes/movie';
import { PlayInfo } from './filmTypes/playInfo';
import { RedeemApi } from './filmTypes/redeemApi';
import { SearchFilmResponse } from './filmTypes/searchFilm';
import { SeriesDetailsResponse } from './filmTypes/series';
import { SeriesEpisodeResponse } from './filmTypes/seriesEpisode';
import { SeriesSeasonResponse } from './filmTypes/seriesSeason';

type FilmHomePage = Array<{
  title: string;
  url: string;
  contentType: string;
  thumbnailUrl: string;
  year: string;
  rating: string;
}>;
type SearchResult = Array<
  Omit<FilmHomePage[number], 'contentType'> & {
    synopsis: string;
    numberOfSeasons?: number;
    quality?: string;
    type: string;
  }
>;

type HlsVariant = {
  bw: number;
  resolution: string;
  name: string;
  url: string;
};

// export type HashProgressData = {
//   difficulty: number;
//   elapsed: number;
//   isCompleted: boolean;
//   canSpeedUp?: boolean;
//   isSpeedingUp?: boolean;
// };

// TODO: Check this in about a month or two, and plan to remove quick crypto entirely and uninstall it depending on future needs
// async function solveChallenge(
//   challenge: string,
//   difficulty: number,
//   signal?: AbortSignal,
//   onProgress?: (data: HashProgressData, triggerSpeedUp?: () => void) => void,
// ): Promise<number | undefined> {
//   if (signal?.aborted) return undefined;

//   let interval: ReturnType<typeof setInterval> | undefined;
//   let elapsed = 0;
//   let speedUpActive = false;

//   const shouldStop = createSynchronizable(false);
//   const shouldSpeedUp = createSynchronizable(false);

//   const triggerSpeedUp = () => {
//     if (!speedUpActive) {
//       speedUpActive = true;
//       shouldSpeedUp.setBlocking(true);
//       if (onProgress) {
//         onProgress({
//           difficulty,
//           elapsed,
//           isCompleted: false,
//           canSpeedUp: false,
//           isSpeedingUp: true,
//         });
//       }
//     }
//   };

//   if (onProgress) {
//     onProgress(
//       { difficulty, elapsed, isCompleted: false, canSpeedUp: false, isSpeedingUp: false },
//       triggerSpeedUp,
//     );
//     interval = setInterval(() => {
//       elapsed++;
//       if (onProgress) {
//         onProgress(
//           {
//             difficulty,
//             elapsed,
//             isCompleted: false,
//             canSpeedUp: elapsed >= 5 && !speedUpActive,
//             isSpeedingUp: speedUpActive,
//           },
//           triggerSpeedUp,
//         );
//       }
//     }, 1000);
//   }

//   const onAbort = () => {
//     shouldStop.setBlocking(true);
//   };
//   if (signal) {
//     signal.addEventListener('abort', onAbort, { once: true });
//   }

//   const hashObj = NitroModules.createHybridObject<NativeHash>('Hash');
//   const targetPrefix = '0'.repeat(difficulty);
//   const maxAttempts = 1e7;

//   let currentNonce = 0;
//   let finalNonce: number | undefined;

//   const singleRes = await runOnRuntimeAsync(AniFlixRuntime, () => {
//     'worklet';
//     for (let nonce = 0; nonce < maxAttempts; nonce++) {
//       if (shouldStop.getDirty()) return { status: 'aborted' as const, nonce };
//       if (shouldSpeedUp.getDirty()) return { status: 'speedup' as const, nonce };

//       const data = challenge + String(nonce);
//       hashObj.createHash('sha256');
//       hashObj.update(data);
//       const hash = cryptoUtils.bufferToString(hashObj.digest('hex'), 'hex');

//       if (hash.startsWith(targetPrefix)) {
//         return { status: 'found' as const, nonce };
//       }
//     }
//     return { status: 'failed' as const, nonce: maxAttempts };
//   });

//   if (singleRes?.status === 'found') {
//     finalNonce = singleRes.nonce;
//   } else if (singleRes?.status === 'speedup') {
//     currentNonce = singleRes.nonce;

//     const TOTAL_THREADS = 4;
//     const extraRuntimes = Array.from({ length: TOTAL_THREADS - 1 }).map((_, i) =>
//       createWorkletRuntime(`HashWorker_${i + 1}`),
//     );

//     const activeRuntimes = [AniFlixRuntime, ...extraRuntimes];

//     const promises = activeRuntimes.map(async (runtime, workerId) => {
//       const multiHashObj = NitroModules.createHybridObject<NativeHash>('Hash');
//       const Worker_Length = activeRuntimes.length;

//       const mRes = await runOnRuntimeAsync(runtime, () => {
//         'worklet';
//         for (let nonce = currentNonce + workerId; nonce < maxAttempts; nonce += Worker_Length) {
//           if (shouldStop.getDirty()) break;

//           const data = challenge + String(nonce);
//           multiHashObj.createHash('sha256');
//           multiHashObj.update(data);
//           const hash = cryptoUtils.bufferToString(multiHashObj.digest('hex'), 'hex');

//           if (hash.startsWith(targetPrefix)) {
//             shouldStop.setBlocking(true);
//             return nonce;
//           }
//         }
//         return undefined;
//       });

//       multiHashObj.dispose();
//       return mRes;
//     });

//     const multiResults = await Promise.all(promises);
//     finalNonce = multiResults.find(n => n !== undefined);
//   }

//   hashObj.dispose();

//   if (signal) {
//     signal.removeEventListener('abort', onAbort);
//   }
//   if (interval) clearInterval(interval);

//   if (onProgress) {
//     onProgress({ difficulty, elapsed, isCompleted: true });
//   }
//   return finalNonce;
// }

// function extractDecryptedIframe(html: string): string {
//   const $ = cheerio.load(html);
//   const directIframe = $('iframe').attr('src');
//   if (directIframe) return directIframe;

//   const styleText = $('style').text();
//   const partBMatch = styleText.match(/--_[a-f0-9]+:"([a-f0-9]{32})"/i);
//   const partB = partBMatch ? partBMatch[1] : null;

//   const vaultDiv = $('div[data-a][data-p][data-v]');
//   const partA = vaultDiv.attr('data-a');
//   const dataP = vaultDiv.attr('data-p'); // Ciphertext (base64)
//   const dataV = vaultDiv.attr('data-v'); // IV (base64)

//   if (partA && partB && dataP && dataV) {
//     const keyHex = partA + partB;
//     const key = Buffer.from(keyHex, 'hex');
//     const iv = Buffer.from(dataV, 'base64');
//     const encryptedData = Buffer.from(dataP, 'base64');

//     const authTag = encryptedData.subarray(encryptedData.length - 16) as any;
//     const ciphertext = encryptedData.subarray(0, encryptedData.length - 16);

//     const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
//     decipher.setAuthTag(authTag);

//     const decryptedBuffer = decipher.update(ciphertext);
//     const finalBuffer = decipher.final();
//     const decryptedUrl = Buffer.concat([decryptedBuffer, finalBuffer]).toString('utf8');

//     return decryptedUrl;
//   }

//   throw new Error('Gagal mengekstrak atau mendekripsi URL video dari embed.');
// }

// async function getChallengeAndSolve(
//   contentId: string,
//   contentType: 'movie' | 'episode',
//   slug: string,
//   signal?: AbortSignal,
//   onProgress?: (data: HashProgressData, triggerSpeedUp?: () => void) => void,
// ): Promise<string> {
//   const apiUrl = `${BASE_URL}/api/watch/challenge`;
//   const response: ChallengeResponse = await fetchPage(apiUrl, {
//     headers: {
//       accept: '*/*',
//       'content-type': 'application/json',
//       origin: BASE_URL,
//       referer: BASE_URL + `/${contentType === 'movie' ? 'movie' : 'series'}/${slug}`,
//     },
//     body: JSON.stringify({ contentId, contentType }),
//     method: 'POST',
//     signal,
//     asJson: true,
//   });
//   const { challenge, difficulty, signature } = response;
//   const nonce = await solveChallenge(challenge, difficulty, signal, onProgress);

//   const solveResponse: SolveChallengeResponse = await fetchPage(BASE_URL + '/api/watch/solve', {
//     headers: {
//       accept: '*/*',
//       'content-type': 'application/json',
//       origin: BASE_URL,
//       referer: BASE_URL + `/${contentType === 'movie' ? 'movie' : 'series'}/${slug}`,
//     },
//     body: JSON.stringify({ challenge, nonce, signature }),
//     method: 'POST',
//     signal,
//     asJson: true,
//   });
//   global.gc?.();
//   return solveResponse.embedUrl;
// }

function formatBandwidthLabel(bw: number): string {
  if (bw <= 0) return 'Auto';
  if (bw >= 1000000) {
    const mbps = (bw / 1000000).toFixed(1).replace(/\.0$/, '');
    return `${mbps} Mbps`;
  }
  const kbps = Math.round(bw / 1000);
  if (kbps < 1) return `${bw} bps`;
  return `${kbps} kbps`;
}

function estimateResolutionFromBandwidth(bw: number): string {
  if (bw <= 0) return 'Auto';
  if (bw < 80000) return formatBandwidthLabel(bw);
  if (bw <= 400000) return '360p';
  if (bw <= 1050000) return '720p';
  if (bw <= 6000000) return '1080p';
  return formatBandwidthLabel(bw);
}

function computeStreamInfLabels(lines: string[]): Map<number, string> {
  const entries: Array<{ index: number; bw: number; baseName: string }> = [];
  const counts = new Map<string, number>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes('#EXT-X-STREAM-INF')) continue;
    const bwStr = (line.match(/BANDWIDTH=(\d+)/) || [0, '0'])[1];
    const bw = parseInt(bwStr, 10) || 0;
    const res = (line.match(/RESOLUTION=(\d+x\d+)/) || [0, 'Unknown'])[1];
    const explicitNameMatch = line.match(/NAME="([^"]+)"/);
    const explicitName = explicitNameMatch ? explicitNameMatch[1] : null;
    const baseName =
      explicitName ?? (res !== 'Unknown' ? res : estimateResolutionFromBandwidth(bw));
    entries.push({ index: i, bw, baseName });
    counts.set(baseName, (counts.get(baseName) ?? 0) + 1);
  }

  const labels = new Map<number, string>();
  for (const entry of entries) {
    const isDuplicate = (counts.get(entry.baseName) ?? 0) > 1;
    if (isDuplicate && entry.bw > 0) {
      const bwLabel = formatBandwidthLabel(entry.bw);
      labels.set(
        entry.index,
        entry.baseName === bwLabel ? entry.baseName : `${entry.baseName} (${bwLabel})`,
      );
    } else {
      labels.set(entry.index, entry.baseName);
    }
  }
  return labels;
}

function resolveMasterPlaylist(content: string, masterUrl: string): HlsVariant[] {
  if (!content.includes('#EXT-X-STREAM-INF')) return [];
  const lines = content.split('\n');
  const labels = computeStreamInfLabels(lines);
  const variants: HlsVariant[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('#EXT-X-STREAM-INF')) {
      const bw = (lines[i].match(/BANDWIDTH=(\d+)/) || [0, '0'])[1];
      const res = (lines[i].match(/RESOLUTION=(\d+x\d+)/) || [0, 'Unknown'])[1];
      const name = labels.get(i) ?? 'Auto';
      let j = i + 1;
      while (j < lines.length && (lines[j].trim() === '' || lines[j].trim().startsWith('#'))) j++;
      if (j < lines.length) {
        const u = lines[j].trim();
        const fullUrl = u.startsWith('http') ? u : new URL(u, masterUrl).toString();
        variants.push({
          bw: parseInt(bw, 10) || 0,
          resolution: res,
          name: name,
          url: fullUrl,
        });
      }
    }
  }
  variants.sort((a, b) => b.bw - a.bw);
  return variants;
}

export const __ALIAS = 'idlix';
export const FILM_DOMAIN = 'z4.idlixku.com';
export const FILM_BASE_URL = 'https://' + FILM_DOMAIN;
const BASE_URL = FILM_BASE_URL;

export const AUTH_CLIENT_VERSION = '1.10.0';
export const PROACTIVE_RENEW_THRESHOLD_SEC = 120;
export const CLAIM_RENEW_THRESHOLD_SEC = 60;
const NON_RECOVERABLE_AUTH_REASONS = new Set(['bad-signature', 'wrong-prefix']);
const DEVICE_BANNED_COOLDOWN_MS = 5 * 60_000;
const AUTH_CREDENTIALS = {
  identifier: 'notarealnamehuh1@proton.me',
  password: 'fryraja321',
} as const;

const INITIAL_AUTH_SEED = {
  refresh_token: 'GsfeONS2a7b2EiYhmh_UPvUZ0yPrNQPrIFqNNrSdz6k',
  refresh_recovery: '0Za_kwMYutWvWHTn4liLrxbMJKO5sPMwpNoI_DQPxm8',
  access_token:
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIwZGZkMTdkOS0xMGNlLTQzNWQtODNmNC03YWRmYTk4ZDA0YmMiLCJlbWFpbCI6Im5vdGFyZWFsbmFtZWh1aDFAcHJvdG9uLm1lIiwidXNlcm5hbWUiOiJub3RhcmVhIiwicm9sZSI6InVzZXIiLCJ0diI6MCwiaXNzIjoibm9icmFuZC1hcGkiLCJhdWQiOiJub2JyYW5kLXdlYiIsImV4cCI6MTc5NzMxMzk4MSwiaWF0IjoxNzk3MzEzMDgxfQ.5komOlmzwwKz7bhh-ZDxpz4GoDeS7t6eryRlnrGg3P8',
  has_access: '1',
  has_session: '1',
  sessionEpoch: 'v1:91cb7512d6cf4619b78d7b2a616d040e',
} as const;

const NB_AUTH_SESSION_EPOCH_KEY = 'nb:auth:session-epoch:v1';
const NB_AUTH_REFRESH_RECOVERY_KEY = 'nb:auth:refresh-recovery:v1';
const NB_AUTH_SEEDED_KEY = 'nb:auth:seeded:v1';
const NB_AUTH_CLIENT_FP_KEY = 'nb:auth:client-fp:v1';
const REFRESH_RECOVERY_RE = /^[A-Za-z0-9_-]{32,128}$/;

type RefreshResult = {
  ok: boolean;
  status?: number;
  transient?: boolean;
  terminal?: boolean;
  race?: boolean;
  user?: unknown;
};

let serverTimeOffsetMs = 0;
let deviceBannedUntilMs = 0;
let cachedSessionEpoch: string | null = null;
let cachedRefreshRecovery: string | null = null;
let cachedClientFp: string | null = null;
let seedPromise: Promise<void> | null = null;
let inFlightRefresh: Promise<RefreshResult> | null = null;
let inFlightLogin: Promise<boolean> | null = null;

function syncServerTime(dateHeader: string | null) {
  if (!dateHeader) return;
  const parsed = Date.parse(dateHeader);
  if (Number.isFinite(parsed) && parsed >= 0) {
    serverTimeOffsetMs = parsed - Date.now();
  }
}

function getServerNowMs(): number {
  return Date.now() + serverTimeOffsetMs;
}

export function getServerNowSeconds(): number {
  return Math.floor(getServerNowMs() / 1000);
}

export function isExternalPentosRedeemUrl(redeemUrl?: string | null): boolean {
  if (!redeemUrl || !redeemUrl.startsWith('http')) return false;
  try {
    const u = new URL(redeemUrl);
    const host = u.hostname.toLowerCase();
    return (
      host === 'em.kryptonitedot.com' ||
      host === 'majorplay.net' ||
      host.endsWith('.majorplay.net') ||
      /^\/api\/play\/?$/.test(u.pathname)
    );
  } catch {
    return false;
  }
}

export function resolveApiBaseOrigin(redeemUrl?: string | null): string {
  if (redeemUrl && redeemUrl.startsWith('http') && !isExternalPentosRedeemUrl(redeemUrl)) {
    try {
      return new URL(redeemUrl).origin;
    } catch {}
  }
  return BASE_URL;
}

export function normalizeRedeemUrl(redeemUrl?: string | null, baseOrigin = BASE_URL): string {
  let target = (redeemUrl ?? '').trim();
  if (!target) target = '/api/watch/session/redeem';
  if (!target.startsWith('http')) {
    if (!target.startsWith('/api/') && target.startsWith('/watch/')) {
      target = '/api' + target;
    }
    target = `${baseOrigin}${target.startsWith('/') ? '' : '/'}${target}`;
  }
  return target;
}

export function isSameOriginRedeemUrl(targetUrl: string, baseOrigin = BASE_URL): boolean {
  try {
    return new URL(targetUrl).origin === new URL(baseOrigin).origin;
  } catch {
    return true;
  }
}

export function isRecoverablePlaybackStatus(
  statusCode: number,
  headers?: Headers | Record<string, string | undefined> | null,
): boolean {
  if (statusCode !== 401 && statusCode !== 403 && statusCode !== 410) {
    return false;
  }
  let reason = '';
  if (headers) {
    if (typeof (headers as Headers).get === 'function') {
      reason = ((headers as Headers).get('x-auth-reason') || '').trim().toLowerCase();
    } else {
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === 'x-auth-reason' && v) {
          reason = v.trim().toLowerCase();
          break;
        }
      }
    }
  }
  if (reason && NON_RECOVERABLE_AUTH_REASONS.has(reason)) {
    return false;
  }
  return true;
}

export function syncPlaybackUrlToken(rawUrl: string, token?: string | null): string {
  if (!token) return rawUrl;
  try {
    const u = new URL(rawUrl);
    u.searchParams.set('t', token);
    if (u.pathname.startsWith('/v/')) {
      u.searchParams.set('pm', 'browser');
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function generateRandomHex(bytes = 16): string {
  return CryptoJS.lib.WordArray.random(bytes).toString(CryptoJS.enc.Hex);
}

async function getClientFingerprint(): Promise<string> {
  if (cachedClientFp) return cachedClientFp;
  try {
    const stored = await SQLiteKV.getItem(NB_AUTH_CLIENT_FP_KEY);
    if (stored && /^[a-f0-9]{64}$/i.test(stored)) {
      cachedClientFp = stored;
      return stored;
    }
  } catch {}
  const fp = CryptoJS.SHA256(`${deviceUserAgent}|${FILM_DOMAIN}`).toString(CryptoJS.enc.Hex);
  cachedClientFp = fp;
  try {
    await SQLiteKV.setItem(NB_AUTH_CLIENT_FP_KEY, fp);
  } catch {}
  return fp;
}

async function getRefreshRecovery(): Promise<string> {
  if (cachedRefreshRecovery && REFRESH_RECOVERY_RE.test(cachedRefreshRecovery)) {
    return cachedRefreshRecovery;
  }
  try {
    const stored = await SQLiteKV.getItem(NB_AUTH_REFRESH_RECOVERY_KEY);
    if (stored && REFRESH_RECOVERY_RE.test(stored)) {
      cachedRefreshRecovery = stored;
      return stored;
    }
  } catch {}
  const recovery = REFRESH_RECOVERY_RE.test(INITIAL_AUTH_SEED.refresh_recovery)
    ? INITIAL_AUTH_SEED.refresh_recovery
    : generateRandomHex(32);
  cachedRefreshRecovery = recovery;
  try {
    await SQLiteKV.setItem(NB_AUTH_REFRESH_RECOVERY_KEY, recovery);
  } catch {}
  return recovery;
}

async function getSessionEpoch(): Promise<string> {
  if (cachedSessionEpoch) return cachedSessionEpoch;
  try {
    const stored = await SQLiteKV.getItem(NB_AUTH_SESSION_EPOCH_KEY);
    if (stored) {
      cachedSessionEpoch = stored;
      return stored;
    }
  } catch {}
  cachedSessionEpoch = INITIAL_AUTH_SEED.sessionEpoch;
  try {
    await SQLiteKV.setItem(NB_AUTH_SESSION_EPOCH_KEY, cachedSessionEpoch);
  } catch {}
  return cachedSessionEpoch;
}

async function rotateSessionEpoch(): Promise<string> {
  const next = `v1:${generateRandomHex(16)}`;
  cachedSessionEpoch = next;
  try {
    await SQLiteKV.setItem(NB_AUTH_SESSION_EPOCH_KEY, next);
  } catch {}
  return next;
}

function parseJwtExp(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    return typeof payload?.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null;
  } catch {
    return null;
  }
}

function hasSessionCookie(cookies: Cookies | null | undefined): boolean {
  return Boolean(cookies?.has_session?.value || cookies?.refresh_token?.value);
}

function isAccessTokenValid(cookies: Cookies | null | undefined, leewaySeconds = 60): boolean {
  const hasAccess = cookies?.has_access?.value;
  const token = cookies?.access_token?.value;
  if (!hasAccess && !token) return false;
  if (token) {
    const exp = parseJwtExp(token);
    if (exp !== null) {
      return exp > Math.floor(getServerNowMs() / 1000) + leewaySeconds;
    }
  }
  return Boolean(hasAccess);
}

async function syncSetCookies(url: string, response: Response) {
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) {
    try {
      await CookieManager.setFromResponse(url, setCookie);
    } catch {}
  }
  try {
    await CookieManager.flush();
  } catch {}
}

async function clearAuthSessionCookies() {
  for (const name of [
    'has_session',
    'has_access',
    'access_token',
    'refresh_token',
    'refresh_recovery',
  ]) {
    try {
      await CookieManager.clearByName(BASE_URL, name);
    } catch {}
  }
  try {
    await CookieManager.flush();
  } catch {}
}

async function seedInitialAuthCookiesIfNeeded() {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    try {
      const alreadySeeded = await SQLiteKV.getItem(NB_AUTH_SEEDED_KEY);
      if (alreadySeeded === '1') return;

      const cookies = await CookieManager.get(BASE_URL).catch(() => ({}) as Cookies);
      if (!cookies?.refresh_token?.value && !cookies?.has_session?.value) {
        const exp = parseJwtExp(INITIAL_AUTH_SEED.access_token);
        const accessExpires = exp ? new Date(exp * 1000).toISOString() : undefined;

        await CookieManager.set(BASE_URL, {
          name: 'refresh_token',
          value: INITIAL_AUTH_SEED.refresh_token,
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
        });
        await CookieManager.set(BASE_URL, {
          name: 'refresh_recovery',
          value: INITIAL_AUTH_SEED.refresh_recovery,
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
        });
        await CookieManager.set(BASE_URL, {
          name: 'access_token',
          value: INITIAL_AUTH_SEED.access_token,
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'lax',
          ...(accessExpires ? { expires: accessExpires } : {}),
        });
        await CookieManager.set(BASE_URL, {
          name: 'has_access',
          value: INITIAL_AUTH_SEED.has_access,
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: 'lax',
          ...(accessExpires ? { expires: accessExpires } : {}),
        });
        await CookieManager.set(BASE_URL, {
          name: 'has_session',
          value: INITIAL_AUTH_SEED.has_session,
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: 'lax',
        });
        await CookieManager.flush();
      }

      const existingEpoch = await SQLiteKV.getItem(NB_AUTH_SESSION_EPOCH_KEY);
      if (!existingEpoch) {
        cachedSessionEpoch = INITIAL_AUTH_SEED.sessionEpoch;
        await SQLiteKV.setItem(NB_AUTH_SESSION_EPOCH_KEY, INITIAL_AUTH_SEED.sessionEpoch);
      }
      const existingRecovery = await SQLiteKV.getItem(NB_AUTH_REFRESH_RECOVERY_KEY);
      if (!existingRecovery) {
        cachedRefreshRecovery = INITIAL_AUTH_SEED.refresh_recovery;
        await SQLiteKV.setItem(NB_AUTH_REFRESH_RECOVERY_KEY, INITIAL_AUTH_SEED.refresh_recovery);
      }
      await SQLiteKV.setItem(NB_AUTH_SEEDED_KEY, '1');
    } catch {}
  })();
  return seedPromise;
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    accept: '*/*',
    'accept-language': 'en-US,en;q=0.9',
    'cache-control': 'no-store',
    'content-type': 'application/json',
    origin: BASE_URL,
    referer: BASE_URL + '/',
    ...userAgentSEC,
    'User-Agent': deviceUserAgent,
    'X-Client-Version': AUTH_CLIENT_VERSION,
    ...extra,
  };
}

async function refreshAuthSession(): Promise<RefreshResult> {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async (): Promise<RefreshResult> => {
    const refreshUrl = `${BASE_URL}/api/auth/refresh?bootstrap=0`;
    const recovery = await getRefreshRecovery();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const res = await fetch(refreshUrl, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
        headers: buildAuthHeaders({
          'X-Refresh-Recovery': recovery,
        }),
      });

      syncServerTime(res.headers.get('date'));
      await syncSetCookies(refreshUrl, res);

      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        return { ok: true, status: res.status, ...body };
      }

      const body = await res.json().catch(() => ({}));

      if (res.status === 409 && body?.code === 'REFRESH_RACE') {
        const deadline = Date.now() + 2500;
        for (const delay of [80, 160, 320, 640]) {
          await new Promise(resolve => setTimeout(resolve, delay));
          if (Date.now() >= deadline) break;
          const meRes = await fetch(`${BASE_URL}/api/auth/me`, {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: buildAuthHeaders(),
          });
          syncServerTime(meRes.headers.get('date'));
          await syncSetCookies(`${BASE_URL}/api/auth/me`, meRes);
          if (meRes.ok) {
            const meBody = await meRes.json().catch(() => null);
            if (meBody && typeof meBody === 'object' && 'user' in meBody) {
              return { ok: true, status: 200, race: true, user: meBody.user };
            }
          } else if (meRes.status !== 401) {
            return { ok: false, status: meRes.status, transient: true, race: true };
          }
        }
        return { ok: false, status: 409, transient: true, race: true };
      }

      if (res.status === 401 && body?.code === 'REFRESH_TERMINAL') {
        await clearAuthSessionCookies();
        await rotateSessionEpoch();
        return { ok: false, status: 401, transient: false, terminal: true };
      }

      return { ok: false, status: res.status, transient: true, terminal: false };
    } catch {
      return { ok: false, transient: true, terminal: false };
    } finally {
      clearTimeout(timeoutId);
    }
  })().finally(() => {
    inFlightRefresh = null;
  });

  return inFlightRefresh;
}

async function loginFilmAccount(replaceExistingSessions = false): Promise<boolean> {
  if (!replaceExistingSessions && inFlightLogin) return inFlightLogin;

  const runLogin = async (replaceSessions: boolean): Promise<boolean> => {
    if (Date.now() < deviceBannedUntilMs) {
      return false;
    }
    const loginUrl = `${BASE_URL}/api/auth/login`;
    const fp = await getClientFingerprint();
    const res = await fetch(loginUrl, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: buildAuthHeaders({
        'X-Client-Fp': fp,
      }),
      body: JSON.stringify({
        identifier: AUTH_CREDENTIALS.identifier,
        password: AUTH_CREDENTIALS.password,
        ...(replaceSessions ? { replaceExistingSessions: true } : {}),
      }),
    });

    syncServerTime(res.headers.get('date'));
    await syncSetCookies(loginUrl, res);

    if (res.ok) {
      deviceBannedUntilMs = 0;
      await rotateSessionEpoch();
      return true;
    }

    const body = await res.json().catch(() => null);
    if (res.status === 409 && body?.code === 'AUTH_DEVICE_LIMIT_REACHED' && !replaceSessions) {
      return runLogin(true);
    }

    if (res.status === 403 && body?.code === 'DEVICE_BANNED') {
      deviceBannedUntilMs = Date.now() + DEVICE_BANNED_COOLDOWN_MS;
    }

    return false;
  };

  if (replaceExistingSessions) {
    return runLogin(true);
  }

  inFlightLogin = runLogin(false).finally(() => {
    inFlightLogin = null;
  });

  return inFlightLogin;
}

async function ensureFilmAuthSession(forceRefresh = false): Promise<boolean> {
  await seedInitialAuthCookiesIfNeeded();
  await getSessionEpoch();

  const cookies = await CookieManager.get(BASE_URL).catch(() => ({}) as Cookies);
  if (!forceRefresh && hasSessionCookie(cookies) && isAccessTokenValid(cookies)) {
    return true;
  }

  if (hasSessionCookie(cookies)) {
    const refreshed = await refreshAuthSession();
    if (refreshed.ok) return true;
    if (refreshed.terminal || refreshed.status === 401) {
      return loginFilmAccount();
    }
    return false;
  }

  return loginFilmAccount();
}

async function getFilmMe(signal?: AbortSignal): Promise<any> {
  await ensureFilmAuthSession();
  const meUrl = `${BASE_URL}/api/auth/me`;
  let res = await fetch(meUrl, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    signal,
    headers: buildAuthHeaders(),
  });
  syncServerTime(res.headers.get('date'));
  await syncSetCookies(meUrl, res);

  if (res.status === 401) {
    const renewed = await ensureFilmAuthSession(true);
    if (renewed) {
      res = await fetch(meUrl, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal,
        headers: buildAuthHeaders(),
      });
      syncServerTime(res.headers.get('date'));
      await syncSetCookies(meUrl, res);
    }
  }

  if (!res.ok) {
    throw new Error(`Failed to fetch account info (${res.status})`);
  }
  return res.json();
}

function fetchPage(
  url: string,
  opt?: RequestInit & { asJson?: false; autoCaptcha?: boolean; _retried?: boolean },
): Promise<string>;
function fetchPage(
  url: string,
  opt?: RequestInit & { asJson: true; autoCaptcha?: boolean; _retried?: boolean },
): Promise<any>;
async function fetchPage(
  url: string,
  opt?: RequestInit & { asJson?: boolean; autoCaptcha?: boolean; _retried?: boolean },
): Promise<any> {
  const { headers: optHeaders, asJson = false, autoCaptcha, _retried, ...restOpt } = opt ?? {};
  const isFilmOrigin = url.startsWith(BASE_URL);
  const isFilmApi = url.startsWith(`${BASE_URL}/api/`) && !url.startsWith(`${BASE_URL}/api/auth/`);

  if (isFilmApi && !_retried) {
    await ensureFilmAuthSession().catch(() => false);
  }

  const response = await fetch(url, {
    ...restOpt,
    credentials: isFilmOrigin ? 'include' : restOpt.credentials,
    headers: {
      accept: '*/*',
      'accept-language': 'en-US,en;q=0.9',
      'cache-control': 'no-cache',
      'content-type': 'application/json',
      pragma: 'no-cache',
      priority: 'u=0, i',
      ...userAgentSEC,
      'upgrade-insecure-requests': '1',
      'User-Agent': deviceUserAgent,
      ...optHeaders,
    },
  });

  syncServerTime(response.headers.get('date'));

  if (isFilmApi && response.status === 401 && !_retried) {
    const renewed = await ensureFilmAuthSession(true).catch(() => false);
    if (renewed) {
      return fetchPage(url, { ...(opt as any), _retried: true });
    }
  }

  if (response.status === 403) {
    if (autoCaptcha !== false) setWebViewOpen.openWebViewCF(true, url);
    throw new Error('Silahkan selesaikan captcha');
  }
  return await (asJson ? response.json() : response.text());
}

// interface JeniusReturnData {
//   hls: boolean;
//   videoImage: null;
//   videoSource: string;
//   securedLink: string;
//   downloadLinks: any[];
//   attachmentLinks: any[];
//   ck: string;
//   subtitleTrackUrl?: string;
// }

// interface MajorPlayAPIReturnData {
//   expiresAt: number;
//   hlsUrl: string;
//   isLegacy: boolean;
//   mpdUrl: string;
//   primaryUrl: string;
//   subtitles: Subtitle[];
// }

// interface Subtitle {
//   label: string;
//   lang: string;
//   path: string;
// }

// async function majorplayGetHLS(urlObj: URL, signal?: AbortSignal): Promise<JeniusReturnData> {
//   const videoId = urlObj.pathname.split('/').at(-1)!;
//   const response: MajorPlayAPIReturnData = await fetchPage(
//     'https://e2e.majorplay.net/api/token/viewer?videoId=' + videoId,
//     {
//       signal,
//       asJson: true,
//       headers: {
//         'user-agent': deviceUserAgent,
//         referer: 'https://e2e.majorplay.net/embed/' + videoId,
//       },
//       method: 'GET',
//     },
//   );
//   return {
//     hls: true,
//     videoImage: null,
//     videoSource: response.primaryUrl,
//     securedLink: response.hlsUrl,
//     downloadLinks: [],
//     attachmentLinks: [],
//     ck: '',
//     subtitleTrackUrl:
//       response.subtitles.find(a => a.lang === 'id')?.path ?? response.subtitles[0]?.path,
//   };
// }

// async function jeniusPlayGetHLS(url: string, signal?: AbortSignal): Promise<JeniusReturnData> {
//   const html: string = await fetchPage(url, {
//     headers: {
//       referer: 'https://jeniusplay.com/',
//     },
//     signal,
//   });
//   if (html.includes('The video is currently being prepared')) {
//     throw new Error('Video sedang disiapkan, silakan coba lagi nanti');
//   }
//   const packedScript =
//     'eval(function(p,a,c,k,e,d)' +
//     html.split('eval(function(p,a,c,k,e,d)')[1].split('</script>')[0];
//   const unpacked = unpack(packedScript);

//   const subtitleTrackUrl: string | undefined = unpacked
//     .split('"kind":"captions","file":"')[1]
//     ?.split('"')[0]
//     .replace(/\\/g, '');
//   const fireplayerId = unpacked.split('FirePlayer("')[1].split('"')[0];

//   const params = new URLSearchParams();
//   params.append('hash', fireplayerId);
//   params.append('r', 'https://jeniusplay.com/');

//   const response = (await fetchPage(
//     'https://jeniusplay.com/player/index.php?data=' + fireplayerId + '&do=getVideo',
//     {
//       method: 'POST',
//       headers: {
//         accept: '*/*',
//         'accept-language': 'en-US,en;q=0.9',
//         'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
//         'x-requested-with': 'XMLHttpRequest',
//         'user-agent':
//           'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
//         referer: 'https://jeniusplay.com/video/' + fireplayerId,
//         origin: 'https://jeniusplay.com',
//       },
//       body: params.toString(),
//       signal,
//       asJson: true,
//     },
//   )) as any;
//   return { ...response, subtitleTrackUrl };
// }

async function getHomepage(signal?: AbortSignal) {
  const api: HomepageApiResponse = await fetchPage(BASE_URL + '/api/homepage', {
    signal,
    asJson: true,
    autoCaptcha: false,
  });
  const allSections = [...api.above, ...api.below];

  const mapContent = (item: Datum | Datum2) => {
    const data = 'content' in item ? item.content : item;
    if (!data) {
      return {
        title: 'Unknown',
        url: '#',
        thumbnailUrl: '',
        contentType: 'Unknown',
        year: 'Unknown',
        rating: 'Unknown',
      };
    }
    const contentType =
      'contentType' in item ? item.contentType : 'contentType' in data ? data.contentType : 'movie';
    const slug = 'slug' in item ? item.slug : data?.slug;
    return {
      title: data.title!,
      url: `${BASE_URL}/api/${contentType === 'movie' ? 'movies' : 'series'}/${slug}`,
      contentType,
      thumbnailUrl: `https://image.tmdb.org/t/p/w500${data.posterPath}`,
      year: (data.releaseDate || data.firstAirDate || 'Unknown').split('-')[0],
      rating: data.voteAverage ?? 'Unknown',
    };
  };

  const featured = allSections.find(s => s.type === 'featured')?.data.map(mapContent) ?? [];
  const trending = allSections.find(s => s.type === 'trending')?.data.map(mapContent) ?? [];
  return {
    featured,
    trending,
  };
}

async function getLatestMovies(page = 1, signal?: AbortSignal) {
  const api: LatestMoviesResponse = await fetchPage(
    `${BASE_URL}/api/movies?page=${page}&limit=36&sort=createdAt`,
    {
      signal,
      asJson: true,
      autoCaptcha: false,
    },
  );
  return api.data.map(item => ({
    title: item.title,
    url: `${BASE_URL}/api/movies/${item.slug}`,
    thumbnailUrl: `https://image.tmdb.org/t/p/w500${item.posterPath}`,
    year: item.releaseDate.split('-')[0],
    contentType: 'movie',
    rating: item.voteAverage ?? 'Unknown',
  }));
}

async function getLatestSeries(page = 1, signal?: AbortSignal) {
  const api: LatestSeriesResponse = await fetchPage(
    `${BASE_URL}/api/series?page=${page}&limit=36&sort=createdAt`,
    {
      signal,
      asJson: true,
      autoCaptcha: false,
    },
  );

  return api.data.map(item => ({
    title: item.title,
    // url: `${BASE_URL}/series/${item.slug}`,
    url: `${BASE_URL}/api/series/${item.slug}`,
    thumbnailUrl: `https://image.tmdb.org/t/p/w500${item.posterPath}`,
    year: item.firstAirDate?.split('-')[0],
    contentType: 'tv_series',
    rating: item.voteAverage ?? 'Unknown',
  }));
}

async function searchFilm(query: string, signal?: AbortSignal) {
  const searchUrl = `${BASE_URL}/api/search?q=${encodeURIComponent(query)}&page=1&limit=24`;
  const api: SearchFilmResponse = await fetchPage(searchUrl, {
    signal,
    asJson: true,
  });
  return api.results.map(item => ({
    title: item.title,
    // url: `${BASE_URL}/${item.contentType === 'movie' ? 'movie' : 'series'}/${item.slug}`,
    url: `${BASE_URL}/api/${item.contentType === 'movie' ? 'movies' : 'series'}/${item.slug}`,
    thumbnailUrl: `https://image.tmdb.org/t/p/w500${item.posterPath}`,
    year: item.releaseDate?.split('-')[0] || item.firstAirDate?.split('-')[0] || 'Unknown',
    rating: String(item.voteAverage ?? 'Unknown'),
    numberOfSeasons: item.numberOfSeasons,
    quality: item.quality,
    synopsis: item.overview,
    type: item.contentType === 'movie' ? 'Movie' : 'Series',
  }));
}

type FilmInfo = {
  title: string;
  genres: string[];
  releaseDate: string;
  coverImage: string;
  backgroundImage: string;
  synopsis: string;
  additionalInfo: { [key: string]: string };
};
type FilmEpisode = {
  episodeImage: string;
  episodeNumber: string;
  episodeId: string;
  episodeTitle: string;
  episodeUrl: string;
  releaseDate: string;
};
type FilmSeason = {
  season: string;
  seasonNumber: number;
  episodes: FilmEpisode[];
};

function getFilmInfo(api: SeriesDetailsResponse | FilmMovieDetailsResponse) {
  const releaseDate = ('releaseDate' in api ? api.releaseDate : api.firstAirDate) || 'Unknown';
  const year = releaseDate.split('-')[0];
  const title = api.title + `${year ? ` (${year})` : ''}`;
  const genres = api.genres?.map(g => g.name) || [];
  const coverImage = `https://image.tmdb.org/t/p/w500${api.posterPath}`;
  const backgroundImage = `https://image.tmdb.org/t/p/w780${api.backdropPath}`;
  const synopsis = api.overview || 'No synopsis available.';
  const additionalInfo: { [key: string]: string } = {};
  additionalInfo.Rating = api.voteAverage ? String(api.voteAverage) : 'Unknown';
  if ('runtime' in api && api.runtime) {
    additionalInfo['Rata-rata waktu tonton'] = `${api.runtime} menit`;
  }
  additionalInfo.Popularitas = api.popularity ? String(api.popularity) : 'Unknown';
  additionalInfo['Bahasa Asli'] = api.originalLanguage || 'Unknown';
  additionalInfo.Negara = api.country || 'Unknown';
  additionalInfo.Status = api.status || 'Unknown';
  additionalInfo.Produksi = api.productionCompanies
    ? api.productionCompanies.map(p => p.name).join(', ')
    : 'Unknown';
  if ('numberOfSeasons' in api && api.numberOfSeasons) {
    additionalInfo['Total season'] = api.numberOfSeasons.toString();
  }
  return { title, genres, releaseDate, coverImage, backgroundImage, synopsis, additionalInfo };
}

type FilmDetails_Detail = {
  type: 'detail';
  info: FilmInfo;
  defaultSeason: FilmSeason;
  seasons: number[];
};
type FilmDetail_Stream = {
  type: 'stream';
  streamingLink: string;
  subtitleLink?: string;
  title: string;
  originalLanguage: string;
  quality?: string;
  country: string;
  director?: string;
  releaseDate: string;
  backgroundImage: string;
  rating: string;
  genres: string[];
  synopsis: string;
  thumbnailUrl: string;
  season?: string;
  episode?: string;
  next?: string;
  prev?: string;
  variants?: HlsVariant[];
  claim?: string;
  redeemUrl?: string;
  renewalToken: string;
  progressToken?: string;
  claimExpiresAt: number;
  expiresTokenAt: number;
  didCookie?: string;
  authCookie?: string;
};
type FilmDetails = FilmDetails_Detail | FilmDetail_Stream;
type PossibleAPIResponse = SeriesDetailsResponse | SeriesEpisodeResponse | FilmMovieDetailsResponse;

async function getFilmAuthCookieHeader(): Promise<string | undefined> {
  const cookies = await CookieManager.get(BASE_URL).catch(() => ({}) as Cookies);
  const order = [
    'did',
    'access_token',
    'refresh_token',
    'refresh_recovery',
    'has_access',
    'has_session',
  ] as const;
  const parts: string[] = [];
  for (const name of order) {
    const val = cookies?.[name]?.value;
    if (val) {
      parts.push(`${name}=${val}`);
    }
  }
  return parts.length > 0 ? parts.join('; ') : undefined;
}

async function getFilmDetails(
  filmUrl: string,
  signal?: AbortSignal,
  onWaitTime?: (waitTime: number, totalWaitTime: number) => void,
): Promise<FilmDetails> {
  const api: PossibleAPIResponse = await fetchPage(filmUrl, { signal, asJson: true });
  if ('defaultSeason' in api) {
    const info = getFilmInfo(api);
    const seasons = api.seasons.map(s => s.seasonNumber);
    const defaultSeason = {
      season: `Season ${api.defaultSeason.seasonNumber}`,
      seasonNumber: api.defaultSeason.seasonNumber,
      episodes: api.defaultSeason.episodes.map(e => ({
        episodeImage: `https://image.tmdb.org/t/p/w500${e.stillPath}`,
        episodeNumber: `${api.defaultSeason.seasonNumber} - ${e.episodeNumber}`,
        episodeId: e.id,
        episodeTitle: e.name,
        episodeUrl: `${BASE_URL}/api/series/${api.slug}/season/${api.defaultSeason.seasonNumber}/episode/${e.episodeNumber}`,
        releaseDate: e.airDate,
      })),
    };
    return { type: 'detail', info, defaultSeason, seasons };
  }
  if ('episode' in api) {
    const epApi = api;
    // const embedUrl = await getChallengeAndSolve(
    //   epApi.episode.id,
    //   'episode',
    //   epApi.series.slug,
    //   signal,
    //   onProgress,
    // );
    // const embedHtml = await fetchPage(BASE_URL + embedUrl, { signal });
    // const extractedEmbedUrl = extractDecryptedIframe(embedHtml);
    // const extractedEmbedUrlObj = new URL(extractedEmbedUrl);
    // let jeniusPlay: JeniusReturnData;
    // if (extractedEmbedUrlObj.host.includes('jeniusplay')) {
    //   jeniusPlay = await jeniusPlayGetHLS(extractedEmbedUrl, signal);
    // } else {
    //   jeniusPlay = await majorplayGetHLS(extractedEmbedUrlObj, signal);
    // }
    const playInfo: PlayInfo = await fetchPage(
      BASE_URL + '/api/watch/play-info/episode/' + epApi.episode.id,
      {
        signal,
        asJson: true,
      },
    );
    const { claimApi, redeemApi } = await redeemVideo(playInfo, signal, onWaitTime);
    let variants: HlsVariant[] = [];
    try {
      const manifestContent = await fetchPage(redeemApi.url, {
        headers: {
          Origin: BASE_URL,
          Referer: BASE_URL + '/',
        },
        signal,
      });
      variants = resolveMasterPlaylist(manifestContent, redeemApi.url);
    } catch {}

    const episodes = epApi.season.episodes;
    const currentIdx = episodes.findIndex(e => e.id === epApi.episode.id);

    const nextEp = episodes[currentIdx + 1];
    const prevEp = episodes[currentIdx - 1];

    const genres: string[] = await fetchPage(`${BASE_URL}/api/series/${epApi.series.slug}`, {
      signal,
      asJson: true,
    }).then(res => res.genres.map((g: any) => g.name));

    const year = epApi.series.firstAirDate?.split('-')[0];

    return {
      type: 'stream',
      title: epApi.series.title + `${year ? ` (${year})` : ''}`,
      originalLanguage: epApi.series.originalLanguage,
      country: epApi.series.country,
      streamingLink: redeemApi.url,
      claim: claimApi.claim,
      redeemUrl: claimApi.redeemUrl,
      subtitleLink:
        redeemApi.subtitles.find(s => s.lang === 'id')?.path ?? redeemApi.subtitles[0]?.path,
      releaseDate: epApi.episode.airDate,
      rating: epApi.episode.voteAverage || '0',
      genres,
      synopsis: epApi.episode.overview || 'Tidak ada deskripsi episode.',
      thumbnailUrl: `https://image.tmdb.org/t/p/w500${epApi.series.posterPath}`,
      backgroundImage: `https://image.tmdb.org/t/p/w780${epApi.series.backdropPath}`,
      season: epApi.season.seasonNumber.toString(),
      episode: epApi.episode.episodeNumber.toString(),
      next: nextEp
        ? `${BASE_URL}/api/series/${epApi.series.slug}/season/${epApi.season.seasonNumber}/episode/${nextEp.episodeNumber}`
        : undefined,
      prev: prevEp
        ? `${BASE_URL}/api/series/${epApi.series.slug}/season/${epApi.season.seasonNumber}/episode/${prevEp.episodeNumber}`
        : undefined,
      variants,
      renewalToken: claimApi.renewalToken,
      progressToken: claimApi.progressToken,
      claimExpiresAt: claimApi.claimExpiresAt,
      expiresTokenAt: redeemApi.expiresAt,
      didCookie: (await CookieManager.get(BASE_URL))?.did?.value,
      authCookie: await getFilmAuthCookieHeader(),
    };
  }

  // (Halaman Movie/Film)
  const movieApi = api;
  // const embedUrl = await getChallengeAndSolve(
  //   movieApi.id,
  //   'movie',
  //   movieApi.slug,
  //   signal,
  //   onProgress,
  // );
  // const embedHtml = await fetchPage(BASE_URL + embedUrl, { signal });
  // const extractedEmbedUrl = extractDecryptedIframe(embedHtml);
  // const extractedEmbedUrlObj = new URL(extractedEmbedUrl);
  // let jeniusPlay: JeniusReturnData;
  // if (extractedEmbedUrlObj.host.includes('jeniusplay')) {
  //   jeniusPlay = await jeniusPlayGetHLS(extractedEmbedUrl, signal);
  // } else {
  //   jeniusPlay = await majorplayGetHLS(extractedEmbedUrlObj, signal);
  // }

  const playInfo: PlayInfo = await fetchPage(
    BASE_URL + '/api/watch/play-info/movie/' + movieApi.id,
    {
      signal,
      asJson: true,
    },
  );
  const { redeemApi, claimApi } = await redeemVideo(playInfo, signal, onWaitTime);

  let variants: HlsVariant[] = [];
  try {
    const manifestContent = await fetchPage(redeemApi.url, {
      headers: {
        Origin: BASE_URL,
        Referer: BASE_URL + '/',
      },
      signal,
    });
    variants = resolveMasterPlaylist(manifestContent, redeemApi.url);
  } catch {}

  const year = movieApi.releaseDate?.split('-')[0];

  return {
    type: 'stream',
    title: movieApi.title + `${year ? ` (${year})` : ''}`,
    originalLanguage: movieApi.originalLanguage,
    quality: movieApi.quality,
    country: movieApi.country,
    director: movieApi.director,
    streamingLink: redeemApi.url,
    claim: claimApi.claim,
    redeemUrl: claimApi.redeemUrl,
    subtitleLink:
      redeemApi.subtitles.find(s => s.lang === 'id')?.path ?? redeemApi.subtitles[0]?.path,
    releaseDate: movieApi.releaseDate,
    rating: movieApi.voteAverage || '0',
    genres: movieApi.genres?.map(g => g.name) || [],
    synopsis: movieApi.overview || 'Tidak ada sinopsis.',
    thumbnailUrl: `https://image.tmdb.org/t/p/w500${movieApi.posterPath}`,
    backgroundImage: `https://image.tmdb.org/t/p/w780${movieApi.backdropPath}`,
    variants,
    renewalToken: claimApi.renewalToken,
    progressToken: claimApi.progressToken,
    claimExpiresAt: claimApi.claimExpiresAt,
    expiresTokenAt: redeemApi.expiresAt,
    didCookie: (await CookieManager.get(BASE_URL))?.did?.value,
    authCookie: await getFilmAuthCookieHeader(),
  };
}

async function claimSession(
  playInfo: PlayInfo,
  signal?: AbortSignal,
  presetVerificationToken?: string,
): Promise<ClaimApi> {
  await ensureFilmAuthSession().catch(() => false);
  const verification = playInfo.verification;
  let presetToken = presetVerificationToken;
  let verificationSolves = 0;
  let retriedAuth = false;

  for (let attempt = 0; attempt < 12; attempt++) {
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }

    let verificationToken = presetToken;
    if (!verificationToken && verification) {
      if (verificationSolves >= 2) {
        throw new Error('Verifikasi pemutaran gagal, silakan coba lagi');
      }
      verificationSolves++;
      verificationToken = await turnstileSolver.solve(
        verification.siteKey,
        verification.action || 'play',
        BASE_URL + '/',
        signal,
      );
    }
    presetToken = undefined;

    const response = await fetch(BASE_URL + '/api/watch/session/claim', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      signal,
      headers: {
        accept: '*/*',
        'accept-language': 'en-US,en;q=0.9',
        'cache-control': 'no-store',
        'content-type': 'application/json',
        ...userAgentSEC,
        'User-Agent': deviceUserAgent,
        origin: BASE_URL,
        referer: BASE_URL + '/',
      },
      body: JSON.stringify({
        gateToken: playInfo.gateToken,
        ...(verificationToken ? { verificationToken } : {}),
      }),
    });

    syncServerTime(response.headers.get('date'));

    if (response.status === 401 && !retriedAuth) {
      retriedAuth = true;
      if (verificationToken) presetToken = verificationToken;
      await ensureFilmAuthSession(true).catch(() => false);
      continue;
    }

    if (response.ok) {
      const decoded = (await response.json()) as ClaimApi;
      if (decoded.kind === 'pentos' || decoded.claim) {
        return decoded;
      }
      if (verificationToken) presetToken = verificationToken;
      const remainingMs = typeof decoded.remainingMs === 'number' ? decoded.remainingMs : 1000;
      const waitMs = Math.min(5000, Math.max(250, remainingMs + 125));
      await new Promise(resolve => setTimeout(resolve, waitMs));
      continue;
    }

    const error = await response.json().catch(() => null);

    if (response.status === 403 && error?.code === 'VERIFICATION_REQUIRED') {
      if (verification && verificationSolves < 2) continue;
      throw new Error('Verifikasi pemutaran gagal, silakan coba lagi');
    }

    if (error?.code === 'PLAYBACK_TITLE_LIMIT') {
      throw new Error(error?.error ?? 'Batas pemutaran judul tercapai, silakan coba lagi nanti');
    }

    if (error?.code === 'VERIFICATION_UNAVAILABLE') {
      throw new Error(error?.error ?? 'Layanan verifikasi sementara tidak tersedia');
    }

    if (response.status === 403) {
      setWebViewOpen.openWebViewCF(true, BASE_URL + '/');
      throw new Error('Silahkan selesaikan captcha');
    }

    throw new Error(error?.error ?? 'Gagal memulai sesi pemutaran');
  }

  throw new Error('Verifikasi pemutaran gagal');
}

export async function refreshWatchClaim(params: {
  renewalToken: string;
  progressToken?: string;
  baseOrigin?: string;
  signal?: AbortSignal;
}): Promise<{ statusCode: number; body: Record<string, any> | null }> {
  const baseOrigin = params.baseOrigin || BASE_URL;
  await ensureFilmAuthSession().catch(() => false);
  const endpoint = `${baseOrigin}/api/watch/session/refresh-claim`;
  const payload = JSON.stringify({
    renewalToken: params.renewalToken,
    ...(params.progressToken ? { progressToken: params.progressToken } : {}),
  });

  const doPost = () =>
    fetch(endpoint, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      signal: params.signal,
      headers: {
        accept: '*/*',
        'content-type': 'application/json',
        'cache-control': 'no-store',
        origin: baseOrigin,
        referer: baseOrigin + '/',
        ...userAgentSEC,
        'User-Agent': deviceUserAgent,
      },
      body: payload,
    });

  let res = await doPost();
  syncServerTime(res.headers.get('date'));
  await syncSetCookies(endpoint, res);

  if (res.status === 401) {
    const renewed = await ensureFilmAuthSession(true).catch(() => false);
    if (renewed) {
      res = await doPost();
      syncServerTime(res.headers.get('date'));
      await syncSetCookies(endpoint, res);
    }
  }

  const body = await res.json().catch(() => null);
  return { statusCode: res.status, body };
}

export async function redeemWatchClaim(params: {
  claim: string;
  redeemUrl?: string;
  baseOrigin?: string;
  signal?: AbortSignal;
}): Promise<{
  statusCode: number;
  isClaimExpired: boolean;
  body: (RedeemApi & Record<string, any>) | null;
}> {
  const baseOrigin = params.baseOrigin || BASE_URL;
  const targetRedeem = normalizeRedeemUrl(params.redeemUrl, baseOrigin);
  const sameOrigin = isSameOriginRedeemUrl(targetRedeem, baseOrigin);
  const payload = JSON.stringify({ claim: params.claim, mode: 'browser' });

  const doPost = () =>
    fetch(targetRedeem, {
      method: 'POST',
      credentials: sameOrigin ? 'include' : 'omit',
      cache: 'no-store',
      signal: params.signal,
      headers: {
        accept: '*/*',
        'content-type': 'application/json',
        'cache-control': 'no-store',
        origin: baseOrigin,
        referer: baseOrigin + '/',
        ...(sameOrigin ? userAgentSEC : {}),
        'User-Agent': deviceUserAgent,
      },
      body: payload,
    });

  if (sameOrigin) {
    await ensureFilmAuthSession().catch(() => false);
  }

  let res = await doPost();
  if (sameOrigin) {
    syncServerTime(res.headers.get('date'));
    await syncSetCookies(targetRedeem, res);
  }

  if (sameOrigin && res.status === 401) {
    const renewed = await ensureFilmAuthSession(true).catch(() => false);
    if (renewed) {
      res = await doPost();
      syncServerTime(res.headers.get('date'));
      await syncSetCookies(targetRedeem, res);
    }
  }

  const body = await res.json().catch(() => null);
  const isClaimExpired = sameOrigin
    ? res.status === 410
    : res.status === 401 || res.status === 410 || res.status === 422;

  return { statusCode: res.status, isClaimExpired, body };
}

async function redeemVideo(
  playInfo: PlayInfo,
  signal?: AbortSignal,
  onWaitTime?: (waitTime: number, totalWaitTime: number) => void,
): Promise<{
  redeemApi: RedeemApi;
  claimApi: ClaimApi;
}> {
  if (playInfo.code === 'PLAYBACK_TITLE_LIMIT') {
    throw new Error(playInfo.error ?? 'Batas pemutaran judul tercapai, silakan coba lagi nanti');
  }

  let claimApi: ClaimApi;

  if (playInfo.kind === 'pentos' && playInfo.claim) {
    claimApi = {
      kind: playInfo.kind,
      claim: playInfo.claim,
      claimExpiresAt: playInfo.claimExpiresAt ?? 0,
      redeemUrl: playInfo.redeemUrl ?? '/api/watch/session/redeem',
      videoId: playInfo.videoId ?? '',
      title: playInfo.title ?? '',
      durationSec: playInfo.durationSec ?? null,
      viewerTier: playInfo.viewerTier ?? '',
      maxHeight: playInfo.maxHeight ?? 0,
      renewalToken: playInfo.renewalToken ?? '',
      progressToken: playInfo.progressToken,
      playbackSessionId: playInfo.playbackSessionId,
    };
  } else {
    let timeout: NodeJS.Timeout | undefined;
    const unlockDelayMs = Math.max(0, (playInfo.unlockAt ?? 0) - (playInfo.serverNow ?? 0));
    const totalWaitTime = Math.floor(unlockDelayMs / 1000) || 0;
    const startTime = Date.now();

    const verification = playInfo.verification;
    let prefetchedToken: Promise<string> | undefined;
    if (verification && unlockDelayMs <= 240_000) {
      prefetchedToken = turnstileSolver.solve(
        verification.siteKey,
        verification.action || 'play',
        BASE_URL + '/',
        signal,
      );
      prefetchedToken.catch(() => {});
    }

    const updateProgress = () => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      onWaitTime?.(Math.min(elapsed, totalWaitTime), totalWaitTime);
    };

    updateProgress();
    if (unlockDelayMs > 0) {
      await new Promise((res, rej) => {
        const interval = setInterval(updateProgress, 1000);
        const handler = () => {
          clearTimeout(timeout);
          clearInterval(interval);
          const err = new Error('Aborted');
          err.name = 'AbortError';
          rej(err);
        };
        if (signal?.aborted) return handler();
        signal?.addEventListener('abort', handler, { once: true });
        timeout = setTimeout(() => {
          signal?.removeEventListener('abort', handler);
          clearInterval(interval);
          res(true);
        }, unlockDelayMs + 125);
      });
    }

    let verificationToken: string | undefined;
    if (prefetchedToken) {
      try {
        verificationToken = await prefetchedToken;
      } catch (error) {
        const fatal =
          signal?.aborted ||
          (error instanceof Error &&
            (error.name === 'AbortError' ||
              error.message === 'Aborted' ||
              error.message === 'Verifikasi dibatalkan' ||
              error.message.includes('timeout')));
        if (fatal) throw error;
        verificationToken = undefined;
      }
    }
    claimApi = await claimSession(playInfo, signal, verificationToken);
  }

  claimApi.redeemUrl = normalizeRedeemUrl(claimApi.redeemUrl, BASE_URL);

  let redeemResult = await redeemWatchClaim({
    claim: claimApi.claim,
    redeemUrl: claimApi.redeemUrl,
    baseOrigin: BASE_URL,
    signal,
  });

  if (redeemResult.isClaimExpired && claimApi.renewalToken) {
    const refreshed = await refreshWatchClaim({
      renewalToken: claimApi.renewalToken,
      progressToken: claimApi.progressToken,
      baseOrigin: BASE_URL,
      signal,
    });
    if (refreshed.statusCode >= 200 && refreshed.statusCode < 300 && refreshed.body?.claim) {
      claimApi.claim = refreshed.body.claim;
      if (refreshed.body.claimExpiresAt) {
        claimApi.claimExpiresAt = Number(refreshed.body.claimExpiresAt);
      }
      if (refreshed.body.renewalToken) {
        claimApi.renewalToken = refreshed.body.renewalToken;
      }
      if (refreshed.body.progressToken) {
        claimApi.progressToken = refreshed.body.progressToken;
      }
      if (refreshed.body.redeemUrl) {
        claimApi.redeemUrl = normalizeRedeemUrl(refreshed.body.redeemUrl, BASE_URL);
      }
      redeemResult = await redeemWatchClaim({
        claim: claimApi.claim,
        redeemUrl: claimApi.redeemUrl,
        baseOrigin: BASE_URL,
        signal,
      });
    }
  }

  if (redeemResult.statusCode < 200 || redeemResult.statusCode >= 300 || !redeemResult.body?.url) {
    throw new Error(
      redeemResult.body?.error ?? `Gagal menukar sesi pemutaran (${redeemResult.statusCode})`,
    );
  }

  return { redeemApi: redeemResult.body, claimApi };
}

async function getFilmSeasonDetails(seasonUrl: string, signal?: AbortSignal): Promise<FilmSeason> {
  const api: SeriesSeasonResponse = await fetchPage(seasonUrl, { signal, asJson: true });
  return {
    season: `Season ${api.season.seasonNumber}`,
    seasonNumber: api.season.seasonNumber,
    episodes: api.season.episodes.map(e => ({
      episodeImage: `https://image.tmdb.org/t/p/w500${e.stillPath}`,
      episodeNumber: `${api.season.seasonNumber} - ${e.episodeNumber}`,
      episodeId: e.id,
      episodeTitle: e.name,
      episodeUrl: `${BASE_URL}/api/series/${api.series.slug}/season/${api.season.seasonNumber}/episode/${e.episodeNumber}`,
      releaseDate: e.airDate,
    })),
  };
}

function filterManifestByResolution(manifest: string, targetRes: string): string {
  if (!targetRes || targetRes === 'Auto') return manifest;

  const lines = manifest.split('\n');
  const labels = computeStreamInfLabels(lines);
  const result: string[] = [];
  let skipNextLine = false;
  let matchedCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (skipNextLine) {
      if (!line.startsWith('#')) {
        skipNextLine = false;
        continue;
      }
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        skipNextLine = false;
      } else {
        continue;
      }
    }

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      if (
        line.includes(`NAME="${targetRes}"`) ||
        line.includes(`RESOLUTION=${targetRes}`) ||
        labels.get(i) === targetRes
      ) {
        matchedCount++;
        result.push(line);
      } else {
        skipNextLine = true;
      }
    } else {
      result.push(line);
    }
  }

  if (matchedCount === 0) return manifest;
  return result.join('\n');
}

function rewriteManifestToLocalProxy(
  STREAMING_MIDDLE_SERVER_PORT: number,
  data: string,
  baseUrl: string,
  masterResolution: string,
): string {
  const lines = data.split('\n');
  let result = '';
  const isMaster = data.includes('#EXT-X-STREAM-INF');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      result += '\n';
      continue;
    }

    if (line.startsWith('#')) {
      if (line.includes('URI="')) {
        const newLine = line.replace(/URI="([^"]+)"/g, (match, url: string) => {
          let fullUrl: string;
          const urlSplit = url.split('/');
          if (urlSplit.length - 1 > 3) {
            fullUrl = url.startsWith('http') ? url : `${baseUrl}/${urlSplit.slice(-3).join('/')}`;
          } else {
            fullUrl = url.startsWith('http') ? url : `${baseUrl}/${url}`;
          }

          const route = isMaster
            ? `/manifest?res=${encodeURIComponent(masterResolution)}&`
            : `/segment?`;
          return `URI="http://localhost:${STREAMING_MIDDLE_SERVER_PORT}${route}url=${encodeURIComponent(fullUrl)}"`;
        });
        result += newLine + '\n';
      } else {
        result += line + '\n';
      }
    } else {
      let fullUrl: string;
      const urlSplit = line.split('/');
      if (urlSplit.length - 1 > 3) {
        fullUrl = line.startsWith('http') ? line : `${baseUrl}/${urlSplit.slice(-3).join('/')}`;
      } else {
        fullUrl = line.startsWith('http') ? line : `${baseUrl}/${line}`;
      }

      const route = isMaster
        ? `/manifest?res=${encodeURIComponent(masterResolution)}&`
        : `/segment?`;
      result += `http://localhost:${STREAMING_MIDDLE_SERVER_PORT}${route}url=${encodeURIComponent(fullUrl)}\n`;
    }
  }

  return result;
}

export const STREAMING_MIDDLE_SERVER_PORT = 43621;

export type TokenRotationResult = {
  rotated: boolean;
  attempted: boolean;
  failed: boolean;
};

export const middleServerCallback = async (
  req: IncomingMessage,
  res: ServerResponse,
  checkAndRotateTokenRef: React.RefObject<(force?: boolean) => Promise<TokenRotationResult | void>>,
  activeTokenRef: React.RefObject<string | undefined>,
) => {
  try {
    const localUrlObj = new URL(`http://localhost${req.url}`);
    const path = localUrlObj.pathname;
    if (path === '/manifest') {
      const initialRot = (await checkAndRotateTokenRef.current(false)) || {
        rotated: false,
        attempted: false,
        failed: false,
      };
      const originalManifestUrl = decodeURIComponent(localUrlObj.searchParams.get('url')!);
      const targetRes = localUrlObj.searchParams.get('res') || 'Auto';

      const manifestHeaders = {
        'Cache-Control': 'no-store',
        origin: FILM_BASE_URL,
        referer: FILM_BASE_URL + '/',
        Accept: '*/*',
        'User-Agent': deviceUserAgent,
      };

      let upstreamUrl = syncPlaybackUrlToken(originalManifestUrl, activeTokenRef.current);
      let manifestResponse = await expoFetch(upstreamUrl, { headers: manifestHeaders });

      if (
        isRecoverablePlaybackStatus(manifestResponse.status, manifestResponse.headers) &&
        !(initialRot.attempted && initialRot.failed)
      ) {
        const forced = await checkAndRotateTokenRef.current(true);
        if (forced?.rotated) {
          upstreamUrl = syncPlaybackUrlToken(originalManifestUrl, activeTokenRef.current);
          manifestResponse = await expoFetch(upstreamUrl, { headers: manifestHeaders });
        }
      }

      if (!manifestResponse.ok) {
        res.statusCode = manifestResponse.status;
        res.end();
        return;
      }

      const upstreamUrlObj = new URL(upstreamUrl);
      let manifestText = await manifestResponse.text();
      if (targetRes !== 'Auto' && manifestText.includes('#EXT-X-STREAM-INF')) {
        manifestText = filterManifestByResolution(manifestText, targetRes);
      }

      const baseUrl =
        upstreamUrlObj.origin +
        upstreamUrlObj.pathname.substring(0, upstreamUrlObj.pathname.lastIndexOf('/'));
      const rebuildHLS = rewriteManifestToLocalProxy(
        STREAMING_MIDDLE_SERVER_PORT,
        manifestText,
        baseUrl,
        targetRes,
      );
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end(rebuildHLS, 'utf-8');
    } else if (req.url.startsWith('/segment')) {
      const initialRot = (await checkAndRotateTokenRef.current(false)) || {
        rotated: false,
        attempted: false,
        failed: false,
      };
      const originalSegmentUrl = decodeURIComponent(localUrlObj.searchParams.get('url')!);

      const fetchHeaders: any = {
        'Cache-Control': 'no-store',
        origin: FILM_BASE_URL,
        referer: FILM_BASE_URL + '/',
        'User-Agent': deviceUserAgent,
      };
      if (req.headers.range || req.headers.Range) {
        fetchHeaders.Range = req.headers.range || req.headers.Range;
      }

      let segmentUrl = syncPlaybackUrlToken(originalSegmentUrl, activeTokenRef.current);
      let segmentResponse = await expoFetch(segmentUrl, {
        headers: fetchHeaders,
      });

      if (
        isRecoverablePlaybackStatus(segmentResponse.status, segmentResponse.headers) &&
        !(initialRot.attempted && initialRot.failed)
      ) {
        const forced = await checkAndRotateTokenRef.current(true);
        if (forced?.rotated) {
          segmentUrl = syncPlaybackUrlToken(originalSegmentUrl, activeTokenRef.current);
          segmentResponse = await expoFetch(segmentUrl, {
            headers: fetchHeaders,
          });
        }
      }

      res.statusCode = segmentResponse.status;
      res.setHeader(
        'Content-Type',
        segmentResponse.headers.get('content-type') || 'application/octet-stream',
      );

      const contentRange = segmentResponse.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      const contentLength = segmentResponse.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);

      try {
        const arrayBuffer = await segmentResponse.arrayBuffer();
        res.end(arrayBuffer);
      } catch {
        res.statusCode = 500;
        res.end();
      }
    } else {
      res.statusCode = 404;
      res.end('Not Found', 'utf-8');
    }
  } catch {
    res.statusCode = 500;
    res.end('Server Error', 'utf-8');
  }
};

export {
  ensureFilmAuthSession,
  filterManifestByResolution,
  getFilmDetails,
  getFilmMe,
  getFilmSeasonDetails,
  getHomepage,
  getLatestMovies,
  getLatestSeries,
  loginFilmAccount,
  refreshAuthSession,
  resolveMasterPlaylist,
  rewriteManifestToLocalProxy,
  searchFilm,
};
export type {
  FilmDetail_Stream,
  FilmDetails,
  FilmDetails_Detail,
  FilmEpisode,
  FilmHomePage,
  FilmInfo,
  FilmSeason,
  HlsVariant,
  SearchResult,
};
