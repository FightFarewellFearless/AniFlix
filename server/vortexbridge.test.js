const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const tempSyncDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aniflix-vb-test-'));
process.env.SYNC_DB_PATH = path.join(tempSyncDir, 'sync.db');

function installMissingServerDepsFallback() {
  const missing = new Set();
  for (const name of ['express', 'sharp', 'archiver', 'p-limit']) {
    try {
      require.resolve(name);
    } catch {
      missing.add(name);
    }
  }
  if (missing.size === 0) return;

  function createMiniExpress() {
    const routes = [];
    const app = (req, res) => {
      const parsed = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      req.path = parsed.pathname;
      req.query = Object.fromEntries(parsed.searchParams.entries());
      req.params = {};
      req.get = name => req.headers[String(name).toLowerCase()];
      res.status = code => {
        res.statusCode = code;
        return res;
      };
      res.set = (k, v) => {
        res.setHeader(k, v);
        return res;
      };
      res.sendStatus = code => {
        res.statusCode = code;
        res.end(String(code));
        return res;
      };
      res.send = body => {
        if (!res.writableEnded) res.end(body);
        return res;
      };
      res.json = obj => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(obj));
        return res;
      };

      for (const route of routes) {
        if (route.method !== req.method) continue;
        const m = route.regex.exec(parsed.pathname);
        if (!m) continue;
        req.params = {};
        route.keys.forEach((key, idx) => {
          req.params[key] = decodeURIComponent(m[idx + 1] || '');
        });
        Promise.resolve(route.handler(req, res)).catch(() => {
          if (!res.writableEnded) res.sendStatus(500);
        });
        return;
      }
      res.sendStatus(404);
    };

    const addRoute = (method, paths, handler) => {
      const list = Array.isArray(paths) ? paths : [paths];
      for (const p of list) {
        const keys = [];
        const pattern =
          '^' +
          p.replace(/:([A-Za-z0-9_]+)/g, (_, key) => {
            keys.push(key);
            return '([^/]+)';
          }) +
          '$';
        routes.push({ method, regex: new RegExp(pattern), keys, handler });
      }
    };

    app.set = () => app;
    app.use = () => app;
    app.get = (paths, handler) => addRoute('GET', paths, handler);
    app.post = (paths, handler) => addRoute('POST', paths, handler);
    app.listen = () => ({ close: () => {} });
    return app;
  }
  createMiniExpress.json = () => (_req, _res, next) => next && next();

  const stubs = {
    express: createMiniExpress,
    sharp: () => ({}),
    archiver: () => ({}),
    'p-limit': () => fn => fn(),
  };

  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (missing.has(request)) return stubs[request];
    return origLoad.call(this, request, parent, isMain);
  };
}

installMissingServerDepsFallback();
const vb = require('./vortexbridge');

test.after(async () => {
  await vb.closeResources();
  try {
    fs.rmSync(tempSyncDir, { recursive: true, force: true });
  } catch {}
});

function makeJwt(exp) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'u1', exp })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function resetState() {
  vb.TOKEN_STORAGE.clear();
  vb.SERVER_AUTH_SESSIONS.clear();
  vb.setUpstreamRequester(null);
}

test('vortexbridge protocol constants and URL helpers align with z4.idlixku.com v1.10.0', () => {
  assert.equal(vb.AUTH_CLIENT_VERSION, '1.10.0');
  assert.equal(vb.PROACTIVE_RENEW_THRESHOLD_SEC, 120);

  assert.equal(vb.isExternalPentosRedeemUrl('https://em.kryptonitedot.com/api/play'), true);
  assert.equal(vb.isExternalPentosRedeemUrl('https://edge.majorplay.net/api/play'), true);
  assert.equal(vb.isExternalPentosRedeemUrl('https://z4.idlixku.com/api/watch/session/redeem'), false);

  assert.equal(vb.getBaseOrigin('https://em.kryptonitedot.com/api/play'), 'https://z4.idlixku.com');
  assert.equal(
    vb.getBaseOrigin('https://z5.idlixku.com/api/watch/session/redeem'),
    'https://z5.idlixku.com',
  );

  assert.equal(
    vb.normalizeRedeemUrl('/watch/session/redeem', 'https://z4.idlixku.com'),
    'https://z4.idlixku.com/api/watch/session/redeem',
  );

  const syncedPentos = vb.syncToken(
    'https://g8.example.space/v/abc123/files/seg-1.webp?t=old',
    'fresh_tok',
  );
  const parsed = new URL(syncedPentos);
  assert.equal(parsed.searchParams.get('t'), 'fresh_tok');
  assert.equal(parsed.searchParams.get('pm'), 'browser');

  const syncedOther = vb.syncToken('https://cdn.example.com/hls/seg-1.ts?t=old', 'fresh_tok');
  const parsedOther = new URL(syncedOther);
  assert.equal(parsedOther.searchParams.get('t'), 'fresh_tok');
  assert.equal(parsedOther.searchParams.get('pm'), null);

  assert.equal(vb.isRecoverablePlaybackStatus(401, {}), true);
  assert.equal(vb.isRecoverablePlaybackStatus(403, {}), true);
  assert.equal(vb.isRecoverablePlaybackStatus(410, {}), true);
  assert.equal(vb.isRecoverablePlaybackStatus(403, { 'x-auth-reason': 'bad-signature' }), false);
  assert.equal(vb.isRecoverablePlaybackStatus(401, { 'X-Auth-Reason': 'wrong-prefix' }), false);
  assert.equal(vb.isRecoverablePlaybackStatus(404, {}), false);

  const oldCookie = `access_token=${makeJwt(1700000100)}; refresh_token=old_r`;
  const newCookie = `access_token=${makeJwt(1700000900)}; refresh_token=new_r`;
  assert.match(vb.pickFresherAuthCookie(oldCookie, newCookie), /refresh_token=new_r/);
  assert.match(vb.pickFresherAuthCookie(newCookie, oldCookie), /refresh_token=new_r/);
});

test('getOrRotateToken recovers from 401 Access token required via refresh with X-Refresh-Recovery -> REFRESH_TERMINAL -> login fallback', async () => {
  resetState();
  const calls = [];
  const now = Math.floor(Date.now() / 1000);
  const freshJwt = makeJwt(now + 900);

  vb.setUpstreamRequester(async (method, url, options) => {
    calls.push({ method, url, headers: options.headers, json: options.json });

    if (url.endsWith('/api/auth/refresh?bootstrap=0')) {
      assert.equal(options.headers['X-Client-Version'], '1.10.0');
      assert.equal(
        options.headers['X-Refresh-Recovery'],
        '0Za_kwMYutWvWHTn4liLrxbMJKO5sPMwpNoI_DQPxm8',
      );
      return {
        statusCode: 401,
        headers: {},
        body: { code: 'REFRESH_TERMINAL', error: 'Refresh token invalid' },
      };
    }

    if (url.endsWith('/api/auth/login')) {
      assert.equal(options.headers['X-Client-Version'], '1.10.0');
      assert.match(options.headers['X-Client-Fp'], /^[a-f0-9]{64}$/);
      if (!options.json.replaceExistingSessions) {
        return {
          statusCode: 409,
          headers: {},
          body: { code: 'AUTH_DEVICE_LIMIT_REACHED' },
        };
      }
      return {
        statusCode: 200,
        headers: {
          'set-cookie': [
            `access_token=${freshJwt}; Path=/; HttpOnly`,
            'refresh_token=fresh_rt; Path=/; HttpOnly',
          ],
        },
        body: { user: { id: 'u1' } },
      };
    }

    if (url.endsWith('/api/watch/session/redeem')) {
      const cookie = options.headers.Cookie || '';
      if (!cookie.includes(`access_token=${freshJwt}`)) {
        return {
          statusCode: 401,
          headers: {},
          body: { error: 'Access token required' },
        };
      }
      return {
        statusCode: 200,
        headers: {},
        body: {
          code: 'ok',
          url: 'https://g8.example.space/v/vid1/master.m3u8?t=renewed_stream_tok&pm=browser',
          expiresAt: now + 1800,
        },
      };
    }

    throw new Error(`Unexpected upstream call: ${method} ${url}`);
  });

  const staleAuthCookie =
    `access_token=${makeJwt(now - 100)}; refresh_token=dead_rt; refresh_recovery=0Za_kwMYutWvWHTn4liLrxbMJKO5sPMwpNoI_DQPxm8`;

  const result = await vb.getOrRotateToken(
    'claim_abc',
    'https://z4.idlixku.com/api/watch/session/redeem',
    now - 10,
    'ren_abc',
    now + 3600,
    'did_123',
    staleAuthCookie,
    'https://g8.example.space/v/vid1/files/seg-1.webp?t=old_tok',
    false,
    'prog_abc',
  );

  assert.equal(result.rotated, true);
  assert.equal(result.failed, false);
  assert.equal(result.token, 'renewed_stream_tok');
  assert.ok(calls.some(c => c.url.endsWith('/api/auth/refresh?bootstrap=0')));
  assert.equal(
    calls.filter(c => c.url.endsWith('/api/auth/login')).length,
    2,
    'Expected initial login + replaceExistingSessions retry',
  );
  resetState();
});

test('refreshUpstreamAuth handles 409 REFRESH_RACE by polling /api/auth/me', async () => {
  resetState();
  const now = Math.floor(Date.now() / 1000);
  const freshJwt = makeJwt(now + 900);
  let meAttempts = 0;

  vb.setUpstreamRequester(async (method, url) => {
    if (url.endsWith('/api/auth/refresh?bootstrap=0')) {
      return { statusCode: 409, headers: {}, body: { code: 'REFRESH_RACE' } };
    }
    if (url.endsWith('/api/auth/me')) {
      meAttempts++;
      if (meAttempts === 1) {
        return { statusCode: 401, headers: {}, body: { error: 'wait' } };
      }
      return {
        statusCode: 200,
        headers: { 'set-cookie': [`access_token=${freshJwt}; Path=/; HttpOnly`] },
        body: { user: { id: 'u1' } },
      };
    }
    throw new Error(`Unexpected call: ${method} ${url}`);
  });

  const res = await vb.refreshUpstreamAuth(
    'https://z4.idlixku.com',
    'refresh_token=rt1; refresh_recovery=0Za_kwMYutWvWHTn4liLrxbMJKO5sPMwpNoI_DQPxm8',
  );
  assert.equal(res.ok, true);
  assert.equal(res.race, true);
  assert.equal(meAttempts, 2);
  assert.match(res.cookieHeader, new RegExp(`access_token=${freshJwt.replace(/\./g, '\\.')}`));
  resetState();
});

test('getOrRotateToken handles HTTP 410 ClaimExpiredError by refreshing claim with progressToken and retrying redeem', async () => {
  resetState();
  const now = Math.floor(Date.now() / 1000);
  const validJwt = makeJwt(now + 900);
  const refreshBodies = [];
  let redeemCount = 0;

  vb.setUpstreamRequester(async (method, url, options) => {
    if (url.endsWith('/api/watch/session/redeem')) {
      redeemCount++;
      if (options.json.claim === 'expired_claim') {
        return { statusCode: 410, headers: {}, body: { error: 'Claim expired' } };
      }
      assert.equal(options.json.claim, 'fresh_claim');
      return {
        statusCode: 200,
        headers: {},
        body: {
          code: 'ok',
          url: 'https://g8.example.space/v/vid2/master.m3u8?t=tok_after_410',
          expiresAt: now + 1800,
        },
      };
    }
    if (url.endsWith('/api/watch/session/refresh-claim')) {
      refreshBodies.push(options.json);
      return {
        statusCode: 200,
        headers: {},
        body: {
          claim: 'fresh_claim',
          claimExpiresAt: now + 3600,
          renewalToken: 'ren_2',
          progressToken: 'prog_2',
        },
      };
    }
    throw new Error(`Unexpected call: ${method} ${url}`);
  });

  const result = await vb.getOrRotateToken(
    'expired_claim',
    'https://z4.idlixku.com/api/watch/session/redeem',
    now + 60, // within 120s proactive threshold!
    'ren_1',
    now + 3600,
    'did_1',
    `access_token=${validJwt}; refresh_token=rt_1`,
    'https://g8.example.space/v/vid2/seg.webp?t=old',
    false,
    'prog_1',
  );

  assert.equal(result.rotated, true);
  assert.equal(result.token, 'tok_after_410');
  assert.equal(redeemCount, 2);
  assert.deepEqual(refreshBodies, [{ renewalToken: 'ren_1', progressToken: 'prog_1' }]);
  resetState();
});

test('getOrRotateToken omits cookies on external Pentos redeem URL and refreshes claim on z4.idlixku.com on 422', async () => {
  resetState();
  const now = Math.floor(Date.now() / 1000);
  const validJwt = makeJwt(now + 900);
  const calls = [];

  vb.setUpstreamRequester(async (method, url, options) => {
    calls.push({ url, cookie: options.headers.Cookie });
    if (url === 'https://em.kryptonitedot.com/api/play') {
      assert.equal(options.headers.Cookie, undefined, 'External Pentos must not receive cookies');
      if (options.json.claim === 'ext_claim_1') {
        return { statusCode: 422, headers: {}, body: { error: 'claim invalid' } };
      }
      return {
        statusCode: 200,
        headers: {},
        body: {
          code: 'ok',
          url: 'https://g8.example.space/v/vid3/master.m3u8?t=ext_tok_ok',
          expiresAt: now + 1800,
        },
      };
    }
    if (url === 'https://z4.idlixku.com/api/watch/session/refresh-claim') {
      assert.match(options.headers.Cookie, /access_token=/);
      return {
        statusCode: 200,
        headers: {},
        body: {
          claim: 'ext_claim_2',
          claimExpiresAt: now + 3600,
          redeemUrl: 'https://em.kryptonitedot.com/api/play',
        },
      };
    }
    throw new Error(`Unexpected call: ${method} ${url}`);
  });

  const res = await vb.getOrRotateToken(
    'ext_claim_1',
    'https://em.kryptonitedot.com/api/play',
    now - 10,
    'ren_ext',
    now + 3600,
    'did_ext',
    `access_token=${validJwt}; refresh_token=rt_ext`,
    'https://g8.example.space/v/vid3/seg.webp?t=old',
    false,
    'prog_ext',
  );

  assert.equal(res.rotated, true);
  assert.equal(res.token, 'ext_tok_ok');
  assert.equal(
    calls.some(c => c.url === 'https://z4.idlixku.com/api/watch/session/refresh-claim'),
    true,
  );
  resetState();
});

test('/api/proxy-segment prevents double-redeem spam on 401 failure and recovers cleanly on 410', async () => {
  resetState();
  const now = Math.floor(Date.now() / 1000);
  const validJwt = makeJwt(now + 900);

  let cdnRequests = [];
  const cdnServer = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    cdnRequests.push({
      path: parsed.pathname,
      t: parsed.searchParams.get('t'),
      pm: parsed.searchParams.get('pm'),
    });
    if (parsed.searchParams.get('t') === 'good_tok') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end('SEGMENT_OK');
      return;
    }
    if (parsed.pathname.includes('gone-test')) {
      res.writeHead(410, { 'Content-Type': 'text/plain' });
      res.end('Gone');
      return;
    }
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
  });
  await new Promise(resolve => cdnServer.listen(0, '127.0.0.1', resolve));
  const cdnPort = cdnServer.address().port;

  const proxyServer = http.createServer(vb.app);
  await new Promise(resolve => proxyServer.listen(0, '127.0.0.1', resolve));
  const proxyPort = proxyServer.address().port;

  try {
    // Subcase A: Redeem fails with 401 and server login also fails -> must NOT double-redeem or double-fetch CDN
    let redeemCalls = 0;
    vb.setUpstreamRequester(async (method, url) => {
      if (url.endsWith('/api/watch/session/redeem')) {
        redeemCalls++;
        return { statusCode: 401, headers: {}, body: { error: 'Access token required' } };
      }
      return { statusCode: 403, headers: {}, body: { code: 'DEVICE_BANNED' } };
    });

    const segUrlA = `http://127.0.0.1:${cdnPort}/v/fail-test/seg.webp?t=expired_tok`;
    const hexA = Buffer.from(segUrlA).toString('hex');
    const respA = await fetch(
      `http://127.0.0.1:${proxyPort}/api/proxy-segment/${hexA}.ts?claim=fail_claim&expiresTokenAt=${now - 50}&redeemUrl=${encodeURIComponent('https://z4.idlixku.com/api/watch/session/redeem')}`,
    );
    assert.equal(respA.status, 403);
    assert.equal(redeemCalls, 1, 'Should NOT redeem twice in one request');
    assert.equal(cdnRequests.length, 1, 'Should NOT re-fetch CDN with same expired token');

    // Subcase B: CDN returns 410 while token looked unexpired -> reactive forced rotation updates t= & pm=browser and returns 200
    resetState();
    cdnRequests = [];
    vb.setUpstreamRequester(async (method, url) => {
      if (url.endsWith('/api/watch/session/redeem')) {
        return {
          statusCode: 200,
          headers: {},
          body: {
            code: 'ok',
            url: `http://127.0.0.1:${cdnPort}/v/gone-test/master.m3u8?t=good_tok`,
            expiresAt: now + 1800,
          },
        };
      }
      throw new Error(`Unexpected call: ${url}`);
    });

    const segUrlB = `http://127.0.0.1:${cdnPort}/v/gone-test/seg.webp?t=stale_tok`;
    const hexB = Buffer.from(segUrlB).toString('hex');
    const respB = await fetch(
      `http://127.0.0.1:${proxyPort}/api/proxy-segment/${hexB}.ts?claim=ok_claim&expiresTokenAt=${now + 600}&claimExpiresAt=${now + 3600}&redeemUrl=${encodeURIComponent('https://z4.idlixku.com/api/watch/session/redeem')}&authCookie=${encodeURIComponent(`access_token=${validJwt}`)}`,
    );
    assert.equal(respB.status, 200);
    assert.equal(await respB.text(), 'SEGMENT_OK');
    assert.equal(cdnRequests.length, 2);
    assert.equal(cdnRequests[1].t, 'good_tok');
    assert.equal(cdnRequests[1].pm, 'browser');
  } finally {
    proxyServer.closeAllConnections?.();
    cdnServer.closeAllConnections?.();
    await new Promise(resolve => proxyServer.close(resolve));
    await new Promise(resolve => cdnServer.close(resolve));
    resetState();
  }
});
