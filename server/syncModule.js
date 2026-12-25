const path = require('node:path');
const { Worker } = require('node:worker_threads');

const DEFAULT_ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TOUCH_THRESHOLD_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const MAX_CIPHERTEXT_CHARS = 6 * 1024 * 1024;
const MAX_WRAPPED_SECRET_CHARS = 8192;
const MAX_REQUEST_BODY_BYTES = 6 * 1024 * 1024 + 65536;
const MAX_PENDING_OPS = 500;

const ROOM_ID_RE = /^[a-f0-9]{32}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;

const ROUTE_ROOM_META = /^\/rooms\/([^/]+)\/meta$/;
const ROUTE_ROOM = /^\/rooms\/([^/]+)$/;
const ROUTE_PAIRINGS = /^\/pairings$/;
const ROUTE_PAIRING_STATUS = /^\/pairings\/([^/]+)\/status$/;
const ROUTE_PAIRING_CLAIM = /^\/pairings\/([^/]+)\/claim$/;
const ROUTE_PAIRING = /^\/pairings\/([^/]+)$/;

function createSlidingWindowLimiter({ maxRequests, windowMs }) {
  const buckets = new Map();

  function prune(now) {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const kept = timestamps.filter(ts => ts > cutoff);
      if (kept.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, kept);
      }
    }
  }

  function isBlocked(key, now) {
    const cutoff = now - windowMs;
    const list = buckets.get(key);
    if (!list) return { blocked: false, retryAfterSec: 0 };
    const kept = list.filter(ts => ts > cutoff);
    if (kept.length === 0) {
      buckets.delete(key);
      return { blocked: false, retryAfterSec: 0 };
    }
    buckets.set(key, kept);
    if (kept.length >= maxRequests) {
      const retryMs = Math.max(1000, kept[0] + windowMs - now);
      return { blocked: true, retryAfterSec: Math.ceil(retryMs / 1000) };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  function record(key, now) {
    const cutoff = now - windowMs;
    const list = buckets.get(key);
    const kept = list ? list.filter(ts => ts > cutoff) : [];
    kept.push(now);
    buckets.set(key, kept);
  }

  function consume(key, now) {
    const state = isBlocked(key, now);
    if (state.blocked) return state;
    record(key, now);
    return { blocked: false, retryAfterSec: 0 };
  }

  return { isBlocked, record, consume, prune };
}

function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  const raw = Array.isArray(cfIp)
    ? cfIp[0]
    : cfIp || req.ip || req.socket?.remoteAddress || 'unknown';
  return String(raw).split(',')[0].trim() || 'unknown';
}

function extractSyncToken(req) {
  const header = req.headers['x-sync-token'];
  const token = Array.isArray(header) ? header[0] : header;
  if (typeof token !== 'string') return '';
  return token.trim().toLowerCase();
}

function isNonNegativeInt(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function parseSinceRevision(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (!/^\d+$/.test(String(raw))) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(body, 'utf8'));
  for (const [key, value] of Object.entries(extraHeaders)) {
    res.setHeader(key, value);
  }
  res.end(body);
}

function readJsonBody(req, maxBytes) {
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error('payload_too_large');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        if (!text.trim()) {
          resolve({});
          return;
        }
        resolve(JSON.parse(text));
      } catch {
        const err = new Error('invalid_json');
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });

    req.on('error', err => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function createSyncRouter(options = {}) {
  const dbPath = options.dbPath || path.resolve(process.cwd(), 'data', 'sync.db');
  const roomTtlMs = options.roomTtlMs ?? DEFAULT_ROOM_TTL_MS;
  const pairingTtlMs = options.pairingTtlMs ?? DEFAULT_PAIRING_TTL_MS;
  const touchThresholdMs = options.touchThresholdMs ?? DEFAULT_TOUCH_THRESHOLD_MS;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
  const maxCiphertextChars = options.maxCiphertextChars ?? MAX_CIPHERTEXT_CHARS;
  const maxWrappedSecretChars = options.maxWrappedSecretChars ?? MAX_WRAPPED_SECRET_CHARS;
  const maxPendingOps = options.maxPendingOps ?? MAX_PENDING_OPS;
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();

  const rlOpts = options.rateLimitOptions || {};
  const claimFailLimiter = createSlidingWindowLimiter({
    maxRequests: rlOpts.claimFailMax ?? 5,
    windowMs: rlOpts.claimFailWindowMs ?? 10 * 60 * 1000,
  });
  const pairingCreateLimiter = createSlidingWindowLimiter({
    maxRequests: rlOpts.pairingCreateMax ?? 10,
    windowMs: rlOpts.pairingCreateWindowMs ?? 10 * 60 * 1000,
  });
  const roomLimiter = createSlidingWindowLimiter({
    maxRequests: rlOpts.roomMax ?? 60,
    windowMs: rlOpts.roomWindowMs ?? 60 * 1000,
  });

  const workerPath = path.join(__dirname, 'syncWorker.js');
  const workerData = {
    dbPath,
    roomTtlMs,
    pairingTtlMs,
    touchThresholdMs,
    maxCiphertextChars,
    maxWrappedSecretChars,
  };

  let worker = null;
  let closing = false;
  let closePromise = null;
  let nextOpId = 1;
  const pending = new Map();

  function rejectAllPending(err) {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  }

  function spawnWorker() {
    const w = new Worker(workerPath, { workerData });
    w.on('message', msg => {
      if (!msg || msg.id === undefined) return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.debugError) {
        console.error('Sync worker error:', msg.debugError);
      }
      entry.resolve(msg);
    });
    w.on('error', err => {
      console.error('Sync worker crashed:', err.message);
      if (worker === w) worker = null;
      rejectAllPending(new Error('worker_unavailable'));
    });
    w.on('exit', code => {
      if (worker === w) worker = null;
      if (!closing && code !== 0) {
        console.error(`Sync worker exited unexpectedly with code ${code}`);
      }
      rejectAllPending(new Error('worker_unavailable'));
    });
    worker = w;
    return w;
  }

  // Spawn eagerly so SQLite schema initialization fails fast if the path is invalid.
  spawnWorker();

  function callWorker(op, payload, now) {
    if (closing && op !== 'close') {
      return Promise.reject(new Error('server_closing'));
    }
    if (op !== 'close' && pending.size >= maxPendingOps) {
      const err = new Error('server_busy');
      err.code = 'SERVER_BUSY';
      return Promise.reject(err);
    }
    const activeWorker = worker || (closing ? null : spawnWorker());
    if (!activeWorker) {
      return Promise.reject(new Error('worker_unavailable'));
    }
    const id = nextOpId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        activeWorker.postMessage({ id, op, payload, now });
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  }

  async function runCleanup() {
    const now = nowFn();
    claimFailLimiter.prune(now);
    pairingCreateLimiter.prune(now);
    roomLimiter.prune(now);
    if (closing) return { deletedRooms: 0, deletedPairings: 0 };
    try {
      return await callWorker('cleanup', null, now);
    } catch (err) {
      console.error('Sync cleanup error:', err.message);
      return { deletedRooms: 0, deletedPairings: 0 };
    }
  }

  let cleanupTimer = null;
  if (cleanupIntervalMs > 0) {
    cleanupTimer = setInterval(() => {
      runCleanup().catch(() => {});
    }, cleanupIntervalMs);
    if (typeof cleanupTimer.unref === 'function') {
      cleanupTimer.unref();
    }
  }

  function sendRateLimited(res, retryAfterSec, serverTime) {
    return sendJson(
      res,
      429,
      { error: 'rate_limited', retryAfterSec, serverTime },
      { 'Retry-After': String(retryAfterSec) },
    );
  }

  function sendWorkerFailure(res, err, serverTime) {
    if (err && err.code === 'SERVER_BUSY') {
      return sendJson(res, 503, { error: 'server_busy', serverTime });
    }
    return sendJson(res, 503, { error: 'sync_unavailable', serverTime });
  }

  async function parseBodyOrRespond(req, res, now) {
    try {
      return await readJsonBody(req, MAX_REQUEST_BODY_BYTES);
    } catch (err) {
      if (err.code === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { error: 'payload_too_large', serverTime: now });
        return null;
      }
      sendJson(res, 400, { error: 'invalid_json', serverTime: now });
      return null;
    }
  }

  async function handler(req, res, next) {
    const now = nowFn();
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      return sendJson(res, 400, { error: 'invalid_url', serverTime: now });
    }
    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';
    const method = String(req.method || 'GET').toUpperCase();

    try {
      let match = pathname.match(ROUTE_ROOM_META);
      if (match && method === 'GET') {
        const limitState = roomLimiter.consume(getClientIp(req), now);
        if (limitState.blocked) return sendRateLimited(res, limitState.retryAfterSec, now);

        const roomId = decodeURIComponent(match[1]).toLowerCase();
        const token = extractSyncToken(req);
        if (!ROOM_ID_RE.test(roomId) || !HEX64_RE.test(token)) {
          return sendJson(res, 400, { error: 'invalid_credentials', serverTime: now });
        }

        const result = await callWorker('getRoomMeta', { roomId, token }, now);
        return sendJson(res, result.status, result.body);
      }

      match = pathname.match(ROUTE_ROOM);
      if (match && method === 'GET') {
        const limitState = roomLimiter.consume(getClientIp(req), now);
        if (limitState.blocked) return sendRateLimited(res, limitState.retryAfterSec, now);

        const roomId = decodeURIComponent(match[1]).toLowerCase();
        const token = extractSyncToken(req);
        if (!ROOM_ID_RE.test(roomId) || !HEX64_RE.test(token)) {
          return sendJson(res, 400, { error: 'invalid_credentials', serverTime: now });
        }

        const sinceRevision = parseSinceRevision(parsedUrl.searchParams.get('sinceRevision'));
        const result = await callWorker('getRoom', { roomId, token, sinceRevision }, now);
        return sendJson(res, result.status, result.body);
      }

      if (match && method === 'PUT') {
        const limitState = roomLimiter.consume(getClientIp(req), now);
        if (limitState.blocked) return sendRateLimited(res, limitState.retryAfterSec, now);

        const roomId = decodeURIComponent(match[1]).toLowerCase();
        const token = extractSyncToken(req);
        if (!ROOM_ID_RE.test(roomId) || !HEX64_RE.test(token)) {
          return sendJson(res, 400, { error: 'invalid_credentials', serverTime: now });
        }

        const body = await parseBodyOrRespond(req, res, now);
        if (body === null) return;

        const { baseRevision, ciphertext, allowCreate } = body && typeof body === 'object' ? body : {};
        const payloadSha256 = String((body && body.payloadSha256) || '').toLowerCase();

        if (
          !isNonNegativeInt(baseRevision) ||
          typeof ciphertext !== 'string' ||
          ciphertext.length === 0 ||
          ciphertext.length > maxCiphertextChars ||
          !HEX64_RE.test(payloadSha256)
        ) {
          return sendJson(res, 400, { error: 'invalid_payload', serverTime: now });
        }

        const result = await callWorker(
          'putRoom',
          { roomId, token, baseRevision, ciphertext, payloadSha256, allowCreate: allowCreate === true },
          now,
        );
        return sendJson(res, result.status, result.body);
      }

      if (ROUTE_PAIRINGS.test(pathname) && method === 'POST') {
        const limitState = pairingCreateLimiter.consume(getClientIp(req), now);
        if (limitState.blocked) return sendRateLimited(res, limitState.retryAfterSec, now);

        const token = extractSyncToken(req);
        const body = await parseBodyOrRespond(req, res, now);
        if (body === null) return;

        const safeBody = body && typeof body === 'object' ? body : {};
        const pairingId = String(safeBody.pairingId || '').toLowerCase();
        const roomId = String(safeBody.roomId || '').toLowerCase();
        const wrappedSecret = safeBody.wrappedSecret;

        if (
          !HEX64_RE.test(token) ||
          !HEX64_RE.test(pairingId) ||
          !ROOM_ID_RE.test(roomId) ||
          typeof wrappedSecret !== 'string' ||
          wrappedSecret.length === 0 ||
          wrappedSecret.length > maxWrappedSecretChars
        ) {
          return sendJson(res, 400, { error: 'invalid_pairing_request', serverTime: now });
        }

        const result = await callWorker(
          'createPairing',
          { pairingId, roomId, token, wrappedSecret },
          now,
        );
        return sendJson(res, result.status, result.body);
      }

      match = pathname.match(ROUTE_PAIRING_STATUS);
      if (match && method === 'GET') {
        const limitState = roomLimiter.consume(getClientIp(req), now);
        if (limitState.blocked) return sendRateLimited(res, limitState.retryAfterSec, now);

        const pairingId = decodeURIComponent(match[1]).toLowerCase();
        const token = extractSyncToken(req);
        if (!HEX64_RE.test(pairingId) || !HEX64_RE.test(token)) {
          return sendJson(res, 400, { error: 'invalid_credentials', serverTime: now });
        }

        const result = await callWorker('getPairingStatus', { pairingId, token }, now);
        return sendJson(res, result.status, result.body);
      }

      match = pathname.match(ROUTE_PAIRING_CLAIM);
      if (match && method === 'POST') {
        const ip = getClientIp(req);
        const blocked = claimFailLimiter.isBlocked(ip, now);
        if (blocked.blocked) return sendRateLimited(res, blocked.retryAfterSec, now);

        const pairingId = decodeURIComponent(match[1]).toLowerCase();
        if (!HEX64_RE.test(pairingId)) {
          claimFailLimiter.record(ip, now);
          return sendJson(res, 404, { error: 'pairing_invalid_or_expired', serverTime: now });
        }

        const result = await callWorker('claimPairing', { pairingId }, now);
        if (result.status !== 200) {
          claimFailLimiter.record(ip, now);
        }
        return sendJson(res, result.status, result.body);
      }

      match = pathname.match(ROUTE_PAIRING);
      if (match && method === 'DELETE') {
        const limitState = roomLimiter.consume(getClientIp(req), now);
        if (limitState.blocked) return sendRateLimited(res, limitState.retryAfterSec, now);

        const pairingId = decodeURIComponent(match[1]).toLowerCase();
        const token = extractSyncToken(req);
        if (!HEX64_RE.test(pairingId) || !HEX64_RE.test(token)) {
          return sendJson(res, 400, { error: 'invalid_credentials', serverTime: now });
        }

        const result = await callWorker('deletePairing', { pairingId, token }, now);
        return sendJson(res, result.status, result.body);
      }

      if (typeof next === 'function') return next();
      return sendJson(res, 404, { error: 'not_found', serverTime: now });
    } catch (err) {
      if (!res.headersSent) {
        if (err && (err.code === 'SERVER_BUSY' || err.message === 'worker_unavailable')) {
          return sendWorkerFailure(res, err, now);
        }
        console.error('Sync handler error:', err.message);
        return sendJson(res, 500, { error: 'internal_error', serverTime: now });
      }
    }
  }

  handler.close = () => {
    if (closePromise) return closePromise;
    closing = true;
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
    const activeWorker = worker;
    closePromise = (async () => {
      if (!activeWorker) return;
      try {
        await Promise.race([
          callWorker('close', null, nowFn()),
          new Promise(resolve => setTimeout(resolve, 2000)),
        ]);
      } catch {}
      try {
        await activeWorker.terminate();
      } catch {}
      worker = null;
    })();
    return closePromise;
  };

  handler.runCleanup = runCleanup;

  return handler;
}

module.exports = {
  createSyncRouter,
  DEFAULT_ROOM_TTL_MS,
  DEFAULT_PAIRING_TTL_MS,
  DEFAULT_TOUCH_THRESHOLD_MS,
};
