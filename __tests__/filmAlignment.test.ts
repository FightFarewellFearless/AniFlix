const mockExpoFetch = jest.fn<any, any[]>();
const mockCookieGet = jest.fn<any, any[]>(async () => ({}));
const mockCookieSet = jest.fn<any, any[]>(async () => true);
const mockCookieSetFromResponse = jest.fn<any, any[]>(async () => true);
const mockCookieClearByName = jest.fn<any, any[]>(async () => true);
const mockCookieFlush = jest.fn<any, any[]>(async () => undefined);
const mockKvGet = jest.fn<any, any[]>(async () => '1');
const mockKvSet = jest.fn<any, any[]>(async () => undefined);

jest.mock('expo/fetch', () => ({
  fetch: (...args: any[]) => mockExpoFetch(...args),
}));

jest.mock('expo-sqlite/kv-store', () => ({
  __esModule: true,
  default: {
    getItem: (...args: any[]) => mockKvGet(...args),
    setItem: (...args: any[]) => mockKvSet(...args),
  },
}));

jest.mock('@preeternal/react-native-cookie-manager', () => ({
  __esModule: true,
  default: {
    get: (...args: any[]) => mockCookieGet(...args),
    set: (...args: any[]) => mockCookieSet(...args),
    setFromResponse: (...args: any[]) => mockCookieSetFromResponse(...args),
    clearByName: (...args: any[]) => mockCookieClearByName(...args),
    flush: (...args: any[]) => mockCookieFlush(...args),
  },
}));

jest.mock('@utils/deviceUserAgent', () => ({
  __esModule: true,
  default: 'TestUA/1.0',
  userAgentSEC: {},
}));

jest.mock('@utils/CFBypass', () => ({
  setWebViewOpen: { openWebViewCF: jest.fn() },
}));

jest.mock('@utils/turnstile', () => ({
  turnstileSolver: { solve: jest.fn(async () => 'ts_token') },
}));

import {
  AUTH_CLIENT_VERSION,
  CLAIM_RENEW_THRESHOLD_SEC,
  FILM_BASE_URL,
  isExternalPentosRedeemUrl,
  isRecoverablePlaybackStatus,
  isSameOriginRedeemUrl,
  middleServerCallback,
  normalizeRedeemUrl,
  PROACTIVE_RENEW_THRESHOLD_SEC,
  redeemWatchClaim,
  refreshWatchClaim,
  resolveApiBaseOrigin,
  syncPlaybackUrlToken,
  TokenRotationResult,
} from '../src/utils/scrapers/film';

function makeJwt(exp: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'u1', exp })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function makeMockResponse(status: number, body: any, headers: Record<string, string> = {}) {
  const normalized = new Map<string, string>(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const textBody = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (name: string) => normalized.get(name.toLowerCase()) ?? null,
    },
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => textBody,
    arrayBuffer: async () => Buffer.from(textBody),
  };
}

describe('React Native film scraper alignment with z4.idlixku.com v1.10.0', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const now = Math.floor(Date.now() / 1000);
    mockCookieGet.mockResolvedValue({
      has_session: { value: '1' },
      has_access: { value: '1' },
      access_token: { value: makeJwt(now + 900) },
      refresh_token: { value: 'rt_1' },
    });
  });

  test('exports aligned constants, origin resolution, token sync, and recoverable status checks', () => {
    expect(AUTH_CLIENT_VERSION).toBe('1.10.0');
    expect(PROACTIVE_RENEW_THRESHOLD_SEC).toBe(120);
    expect(CLAIM_RENEW_THRESHOLD_SEC).toBe(60);

    expect(isExternalPentosRedeemUrl('https://em.kryptonitedot.com/api/play')).toBe(true);
    expect(isExternalPentosRedeemUrl('https://edge.majorplay.net/api/play')).toBe(true);
    expect(isExternalPentosRedeemUrl(`${FILM_BASE_URL}/api/watch/session/redeem`)).toBe(false);

    expect(resolveApiBaseOrigin('https://em.kryptonitedot.com/api/play')).toBe(FILM_BASE_URL);
    expect(normalizeRedeemUrl('/watch/session/redeem')).toBe(
      `${FILM_BASE_URL}/api/watch/session/redeem`,
    );
    expect(isSameOriginRedeemUrl('https://em.kryptonitedot.com/api/play', FILM_BASE_URL)).toBe(
      false,
    );

    const syncedPentos = syncPlaybackUrlToken(
      'https://g8.example.space/v/abc/files/seg-1.webp?t=old',
      'fresh_rn',
    );
    const parsedPentos = new URL(syncedPentos);
    expect(parsedPentos.searchParams.get('t')).toBe('fresh_rn');
    expect(parsedPentos.searchParams.get('pm')).toBe('browser');

    const syncedNonPentos = syncPlaybackUrlToken(
      'https://cdn.example.com/hls/seg-1.ts?t=old',
      'fresh_rn',
    );
    const parsedOther = new URL(syncedNonPentos);
    expect(parsedOther.searchParams.get('t')).toBe('fresh_rn');
    expect(parsedOther.searchParams.get('pm')).toBeNull();

    expect(isRecoverablePlaybackStatus(401, {})).toBe(true);
    expect(isRecoverablePlaybackStatus(403, {})).toBe(true);
    expect(isRecoverablePlaybackStatus(410, {})).toBe(true);
    expect(isRecoverablePlaybackStatus(403, { 'x-auth-reason': 'bad-signature' })).toBe(false);
    expect(isRecoverablePlaybackStatus(401, { 'X-Auth-Reason': 'wrong-prefix' })).toBe(false);
  });

  test('redeemWatchClaim distinguishes same-origin 410 vs external Pentos credentials:omit + 422', async () => {
    const fetchMock = jest.fn();
    (global as any).fetch = fetchMock;

    fetchMock.mockResolvedValueOnce(makeMockResponse(410, { error: 'Claim expired' }));
    const sameOriginRes = await redeemWatchClaim({
      claim: 'c1',
      redeemUrl: '/watch/session/redeem',
    });
    expect(sameOriginRes.statusCode).toBe(410);
    expect(sameOriginRes.isClaimExpired).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(`${FILM_BASE_URL}/api/watch/session/redeem`);
    expect(fetchMock.mock.calls[0][1].credentials).toBe('include');

    fetchMock.mockResolvedValueOnce(makeMockResponse(422, { error: 'Invalid claim' }));
    const extRes = await redeemWatchClaim({
      claim: 'c2',
      redeemUrl: 'https://em.kryptonitedot.com/api/play',
    });
    expect(extRes.statusCode).toBe(422);
    expect(extRes.isClaimExpired).toBe(true);
    expect(fetchMock.mock.calls[1][1].credentials).toBe('omit');
  });

  test('refreshWatchClaim forwards progressToken in POST body', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(
      makeMockResponse(200, {
        claim: 'c_new',
        claimExpiresAt: 1999999999,
        renewalToken: 'r_new',
        progressToken: 'p_new',
      }),
    );
    (global as any).fetch = fetchMock;

    const res = await refreshWatchClaim({
      renewalToken: 'r_old',
      progressToken: 'p_old',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body?.claim).toBe('c_new');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      renewalToken: 'r_old',
      progressToken: 'p_old',
    });
  });

  test('middleServerCallback recovers on 410 with pm=browser and prevents double-rotate when initial rotation failed', async () => {
    // Subcase A: CDN returns 410 -> forces rotation -> retries with new token + pm=browser
    const activeTokenRef = { current: 'old_tok' };
    const checkAndRotateTokenRef = {
      current: jest.fn(async (force?: boolean): Promise<TokenRotationResult> => {
        if (force) {
          activeTokenRef.current = 'new_tok';
          return { rotated: true, attempted: true, failed: false };
        }
        return { rotated: false, attempted: false, failed: false };
      }),
    };

    mockExpoFetch
      .mockResolvedValueOnce(makeMockResponse(410, 'Gone', { 'content-type': 'text/plain' }))
      .mockResolvedValueOnce(makeMockResponse(200, 'SEG_OK', { 'content-type': 'video/mp2t' }));

    const resA: any = {
      statusCode: 0,
      headers: {} as Record<string, string>,
      body: null as any,
      setHeader(k: string, v: string) {
        this.headers[k] = v;
      },
      end(data?: any) {
        this.body = data;
      },
    };

    const segUrl = 'https://g8.example.space/v/vid1/files/seg-1.webp?t=old_tok';
    await middleServerCallback(
      { url: `/segment?url=${encodeURIComponent(segUrl)}`, headers: {} } as any,
      resA,
      checkAndRotateTokenRef,
      activeTokenRef,
    );

    expect(resA.statusCode).toBe(200);
    expect(mockExpoFetch).toHaveBeenCalledTimes(2);
    const secondUrl = new URL(mockExpoFetch.mock.calls[1][0]);
    expect(secondUrl.searchParams.get('t')).toBe('new_tok');
    expect(secondUrl.searchParams.get('pm')).toBe('browser');

    // Subcase B: initial rotation already attempted and failed -> CDN 403 must NOT force-rotate again
    mockExpoFetch.mockReset();
    mockExpoFetch.mockResolvedValueOnce(
      makeMockResponse(403, 'Forbidden', { 'content-type': 'text/plain' }),
    );
    const failRotateRef = {
      current: jest.fn(
        async (): Promise<TokenRotationResult> => ({
          rotated: false,
          attempted: true,
          failed: true,
        }),
      ),
    };
    const resB: any = {
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
    };

    await middleServerCallback(
      { url: `/segment?url=${encodeURIComponent(segUrl)}`, headers: {} } as any,
      resB,
      failRotateRef,
      { current: 'expired_tok' },
    );

    expect(resB.statusCode).toBe(403);
    expect(failRotateRef.current).toHaveBeenCalledTimes(1);
    expect(mockExpoFetch).toHaveBeenCalledTimes(1);
  });
});
