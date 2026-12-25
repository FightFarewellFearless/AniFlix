const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createSyncRouter } = require('./syncModule');

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

async function startTestServer(options = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aniflix-sync-test-'));
  const dbPath = path.join(tempDir, 'sync.db');
  const syncRouter = createSyncRouter({
    dbPath,
    cleanupIntervalMs: 0,
    ...options,
  });

  const server = http.createServer((req, res) => {
    if ((req.url || '').startsWith('/api/sync')) {
      req.url = (req.url || '').slice('/api/sync'.length) || '/';
      return syncRouter(req, res, () => {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not_found' }));
      });
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/sync`;

  return {
    baseUrl,
    dbPath,
    syncRouter,
    async close() {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
      await syncRouter.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

async function jsonRequest(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json();
  return { status: res.status, body, headers: res.headers };
}

test('sync room uses SQLite WAL, optimistic locking, checksum validation, and sliding TTL', async () => {
  let fakeNow = 1_700_000_000_000;
  const ctx = await startTestServer({ now: () => fakeNow });
  try {
    // Wait for worker initialization before inspecting the SQLite file directly.
    await ctx.syncRouter.runCleanup();
    const inspectDb = new DatabaseSync(ctx.dbPath, { readOnly: true });
    const modeRow = inspectDb.prepare('PRAGMA journal_mode').get();
    assert.equal(Object.values(modeRow)[0].toLowerCase(), 'wal');
    inspectDb.close();

    const roomId = randomHex(16);
    const token = randomHex(32);
    const payload1 = JSON.stringify({ v: 1, data: 'alpha' });
    const hash1 = sha256Hex(payload1);

    const badChecksum = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      method: 'PUT',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({
        baseRevision: 0,
        ciphertext: payload1,
        payloadSha256: sha256Hex('different'),
      }),
    });
    assert.equal(badChecksum.status, 400);
    assert.equal(badChecksum.body.error, 'checksum_mismatch');

    const created = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      method: 'PUT',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({
        baseRevision: 0,
        ciphertext: payload1,
        payloadSha256: hash1,
      }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.revision, 1);
    assert.equal(created.body.serverTime, fakeNow);

    const wrongToken = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      headers: { 'X-Sync-Token': randomHex(32) },
    });
    assert.equal(wrongToken.status, 401);

    const upToDate = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}?sinceRevision=1`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(upToDate.status, 200);
    assert.equal(upToDate.body.upToDate, true);
    assert.equal(upToDate.body.ciphertext, undefined);

    const payload2 = JSON.stringify({ v: 1, data: 'beta' });
    const updated = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      method: 'PUT',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({
        baseRevision: 1,
        ciphertext: payload2,
        payloadSha256: sha256Hex(payload2),
      }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.revision, 2);

    const conflict = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      method: 'PUT',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({
        baseRevision: 1,
        ciphertext: payload1,
        payloadSha256: hash1,
      }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error, 'revision_conflict');
    assert.equal(conflict.body.revision, 2);
    assert.equal(conflict.body.ciphertext, payload2);

    // Advance 20 days and touch meta to extend sliding TTL.
    fakeNow += 20 * 24 * 60 * 60 * 1000;
    const meta = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}/meta`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(meta.status, 200);

    // Advance another 20 days (40 total, 20 since last touch): room must still exist.
    fakeNow += 20 * 24 * 60 * 60 * 1000;
    const stillAlive = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}/meta`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(stillAlive.status, 200);

    // Advance 31 days past last touch: room expires, then auto-reseeds via allowCreate.
    fakeNow += 31 * 24 * 60 * 60 * 1000;
    const expired = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}/meta`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(expired.status, 404);
    assert.equal(expired.body.error, 'room_not_found');

    const reseedDenied = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      method: 'PUT',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({
        baseRevision: 2,
        ciphertext: payload2,
        payloadSha256: sha256Hex(payload2),
      }),
    });
    assert.equal(reseedDenied.status, 404);

    const reseeded = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      method: 'PUT',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({
        baseRevision: 2,
        ciphertext: payload2,
        payloadSha256: sha256Hex(payload2),
        allowCreate: true,
      }),
    });
    assert.equal(reseeded.status, 201);
    assert.equal(reseeded.body.revision, 1);
  } finally {
    await ctx.close();
  }
});

test('throttles TTL touch writes, handles concurrent bursts cleanly, and runs batched cleanup', async () => {
  let fakeNow = 1_710_000_000_000;
  const ctx = await startTestServer({
    now: () => fakeNow,
    rateLimitOptions: { roomMax: 200, roomWindowMs: 60 * 1000 },
  });
  try {
    const roomId = randomHex(16);
    const token = randomHex(32);
    const payload = JSON.stringify({ v: 1, data: 'burst' });
    const created = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      method: 'PUT',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({
        baseRevision: 0,
        ciphertext: payload,
        payloadSha256: sha256Hex(payload),
      }),
    });
    assert.equal(created.status, 201);
    const initialExpiresAt = created.body.expiresAt;

    // GET 1 hour later must not rewrite expiresAt (stays read-only).
    fakeNow += 60 * 60 * 1000;
    const earlyMeta = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}/meta`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(earlyMeta.status, 200);
    assert.equal(earlyMeta.body.expiresAt, initialExpiresAt);

    // GET 25 hours after creation must extend expiresAt.
    fakeNow += 24 * 60 * 60 * 1000;
    const laterMeta = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}/meta`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(laterMeta.status, 200);
    assert.ok(laterMeta.body.expiresAt > initialExpiresAt);

    // 40 concurrent GET and PUT requests must succeed with 200 or 409, never 500 or SQLITE_BUSY.
    const burst = [];
    for (let i = 0; i < 40; i++) {
      if (i % 2 === 0) {
        burst.push(
          jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
            headers: { 'X-Sync-Token': token },
          }),
        );
      } else {
        const nextPayload = JSON.stringify({ v: 1, data: `burst-${i}` });
        burst.push(
          jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
            method: 'PUT',
            headers: { 'X-Sync-Token': token },
            body: JSON.stringify({
              baseRevision: 1,
              ciphertext: nextPayload,
              payloadSha256: sha256Hex(nextPayload),
            }),
          }),
        );
      }
    }
    const results = await Promise.all(burst);
    for (const r of results) {
      assert.ok(r.status === 200 || r.status === 409, `unexpected status ${r.status}`);
    }

    // Batched cleanup deletes expired rooms.
    fakeNow += 31 * 24 * 60 * 60 * 1000;
    const cleaned = await ctx.syncRouter.runCleanup();
    assert.equal(cleaned.deletedRooms, 1);
    const afterClean = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}/meta`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(afterClean.status, 404);
  } finally {
    await ctx.close();
  }
});

test('pairing sessions are one-time claimable, expire cleanly, and rate-limit failed claims', async () => {
  let fakeNow = 1_700_000_000_000;
  const ctx = await startTestServer({
    now: () => fakeNow,
    rateLimitOptions: { claimFailMax: 5, claimFailWindowMs: 10 * 60 * 1000 },
  });
  try {
    const roomId = randomHex(16);
    const token = randomHex(32);
    const ct = 'cipher-initial';
    const created = await jsonRequest(`${ctx.baseUrl}/rooms/${roomId}`, {
      method: 'PUT',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({ baseRevision: 0, ciphertext: ct, payloadSha256: sha256Hex(ct) }),
    });
    assert.equal(created.status, 201);

    const pairingId = sha256Hex('pairing-1');
    const wrappedSecret = 'wrapped-secret-payload';
    const paired = await jsonRequest(`${ctx.baseUrl}/pairings`, {
      method: 'POST',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({ pairingId, roomId, wrappedSecret }),
    });
    assert.equal(paired.status, 201);

    const statusBefore = await jsonRequest(`${ctx.baseUrl}/pairings/${pairingId}/status`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(statusBefore.status, 200);
    assert.equal(statusBefore.body.claimed, false);

    const claim1 = await jsonRequest(`${ctx.baseUrl}/pairings/${pairingId}/claim`, {
      method: 'POST',
    });
    assert.equal(claim1.status, 200);
    assert.equal(claim1.body.wrappedSecret, wrappedSecret);

    const statusAfter = await jsonRequest(`${ctx.baseUrl}/pairings/${pairingId}/status`, {
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(statusAfter.status, 200);
    assert.equal(statusAfter.body.claimed, true);

    // Second claim must fail and count against failure limit.
    const claim2 = await jsonRequest(`${ctx.baseUrl}/pairings/${pairingId}/claim`, {
      method: 'POST',
    });
    assert.equal(claim2.status, 404);

    // Expired pairing cannot be claimed.
    const expiringId = sha256Hex('pairing-expiring');
    await jsonRequest(`${ctx.baseUrl}/pairings`, {
      method: 'POST',
      headers: { 'X-Sync-Token': token },
      body: JSON.stringify({ pairingId: expiringId, roomId, wrappedSecret: 'other' }),
    });
    fakeNow += 6 * 60 * 1000;
    const expiredClaim = await jsonRequest(`${ctx.baseUrl}/pairings/${expiringId}/claim`, {
      method: 'POST',
    });
    assert.equal(expiredClaim.status, 404);

    // Trigger remaining failures until 429 rate limit activates.
    for (let i = 0; i < 3; i++) {
      const fail = await jsonRequest(`${ctx.baseUrl}/pairings/${sha256Hex(`bad-${i}`)}/claim`, {
        method: 'POST',
      });
      assert.equal(fail.status, 404);
    }
    const blocked = await jsonRequest(`${ctx.baseUrl}/pairings/${sha256Hex('bad-limit')}/claim`, {
      method: 'POST',
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, 'rate_limited');

    // Delete pairing cleanup works.
    const del = await jsonRequest(`${ctx.baseUrl}/pairings/${pairingId}`, {
      method: 'DELETE',
      headers: { 'X-Sync-Token': token },
    });
    assert.equal(del.status, 200);
    assert.equal(del.body.deleted, true);
  } finally {
    await ctx.close();
  }
});
