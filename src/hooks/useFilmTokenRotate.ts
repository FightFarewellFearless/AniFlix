import {
  CLAIM_RENEW_THRESHOLD_SEC,
  FilmDetail_Stream,
  getServerNowSeconds,
  PROACTIVE_RENEW_THRESHOLD_SEC,
  redeemWatchClaim,
  refreshWatchClaim,
  resolveApiBaseOrigin,
  TokenRotationResult,
} from '@/utils/scrapers/film';
import { useCallback, useEffect, useRef } from 'react';

const REDEEM_CAP_MAX = 6;
const REDEEM_CAP_WINDOW_MS = 60_000;
const FAILURE_COOLDOWN_MS = 5_000;

export function useFilmTokenRotate(data: FilmDetail_Stream) {
  const activeTokenRef = useRef<string>('');
  const currentExpiresTokenAtRef = useRef<number>(data.expiresTokenAt || 0);
  const claimRef = useRef<string | undefined>(data.claim);
  const redeemUrlRef = useRef<string | undefined>(data.redeemUrl);
  const renewalTokenRef = useRef<string>(data.renewalToken || '');
  const progressTokenRef = useRef<string | undefined>(data.progressToken);
  const claimExpiresAtRef = useRef<number>(data.claimExpiresAt || 0);
  const renewalRejectedRef = useRef<boolean>(false);
  const lastFailureAtRef = useRef<number>(0);
  const redeemTimestampsRef = useRef<number[]>([]);
  const inFlightRef = useRef<Promise<TokenRotationResult> | null>(null);

  useEffect(() => {
    claimRef.current = data.claim;
    redeemUrlRef.current = data.redeemUrl;
    renewalTokenRef.current = data.renewalToken || '';
    progressTokenRef.current = data.progressToken;
    claimExpiresAtRef.current = data.claimExpiresAt || 0;
    currentExpiresTokenAtRef.current = data.expiresTokenAt || 0;
    renewalRejectedRef.current = false;
    lastFailureAtRef.current = 0;
    redeemTimestampsRef.current = [];
    if (data && data.type === 'stream' && data.streamingLink) {
      try {
        const urlObj = new URL(data.streamingLink);
        const token = urlObj.searchParams.get('t');
        if (token) activeTokenRef.current = token;
      } catch {}
    }
  }, [data]);

  const checkAndRotateToken = useCallback(async (force = false): Promise<TokenRotationResult> => {
    if (inFlightRef.current) {
      return inFlightRef.current;
    }

    const now = getServerNowSeconds();
    const needStage1 = Boolean(
      renewalTokenRef.current &&
      !renewalRejectedRef.current &&
      (!claimRef.current ||
        claimExpiresAtRef.current <= 0 ||
        claimExpiresAtRef.current < now + CLAIM_RENEW_THRESHOLD_SEC),
    );
    const needStage2 = Boolean(
      claimRef.current &&
      (force ||
        !activeTokenRef.current ||
        currentExpiresTokenAtRef.current < now + PROACTIVE_RENEW_THRESHOLD_SEC),
    );

    if (!needStage1 && !needStage2) {
      return { rotated: false, attempted: false, failed: false };
    }

    if (
      lastFailureAtRef.current > 0 &&
      Date.now() - lastFailureAtRef.current < FAILURE_COOLDOWN_MS
    ) {
      return { rotated: false, attempted: false, failed: true };
    }

    const run = async (): Promise<TokenRotationResult> => {
      const baseOrigin = resolveApiBaseOrigin(redeemUrlRef.current);
      let attempted = false;
      let rotated = false;
      let failed = false;

      const recordRedeemAttempt = () => {
        const nowMs = Date.now();
        redeemTimestampsRef.current = redeemTimestampsRef.current.filter(
          ts => nowMs - ts < REDEEM_CAP_WINDOW_MS,
        );
        if (redeemTimestampsRef.current.length >= REDEEM_CAP_MAX) {
          return false;
        }
        redeemTimestampsRef.current.push(nowMs);
        return true;
      };

      const doRefreshClaim = async (): Promise<boolean> => {
        if (!renewalTokenRef.current || renewalRejectedRef.current) return false;
        attempted = true;
        try {
          const refreshed = await refreshWatchClaim({
            renewalToken: renewalTokenRef.current,
            progressToken: progressTokenRef.current,
            baseOrigin,
          });
          if (refreshed.statusCode === 400) {
            renewalRejectedRef.current = true;
            return false;
          }
          if (refreshed.statusCode >= 200 && refreshed.statusCode < 300 && refreshed.body?.claim) {
            claimRef.current = refreshed.body.claim;
            if (refreshed.body.claimExpiresAt) {
              claimExpiresAtRef.current = Number(refreshed.body.claimExpiresAt);
            }
            if (refreshed.body.renewalToken) {
              renewalTokenRef.current = refreshed.body.renewalToken;
            }
            if (refreshed.body.progressToken) {
              progressTokenRef.current = refreshed.body.progressToken;
            }
            if (refreshed.body.redeemUrl) {
              redeemUrlRef.current = refreshed.body.redeemUrl;
            }
            return true;
          }
        } catch {}
        return false;
      };

      const doRedeem = async (): Promise<{ ok: boolean; isClaimExpired: boolean }> => {
        if (!claimRef.current) return { ok: false, isClaimExpired: false };
        if (!recordRedeemAttempt()) return { ok: false, isClaimExpired: false };
        attempted = true;
        try {
          const res = await redeemWatchClaim({
            claim: claimRef.current,
            redeemUrl: redeemUrlRef.current,
            baseOrigin,
          });
          if (res.statusCode >= 200 && res.statusCode < 300 && res.body?.url) {
            const newToken = new URL(res.body.url).searchParams.get('t');
            if (newToken) {
              const nextExp = res.body.expiresAt ?? res.body.expiresTokenAt;
              if (nextExp) currentExpiresTokenAtRef.current = Number(nextExp);
              activeTokenRef.current = newToken;
              lastFailureAtRef.current = 0;
              return { ok: true, isClaimExpired: false };
            }
          }
          return { ok: false, isClaimExpired: res.isClaimExpired };
        } catch {
          return { ok: false, isClaimExpired: false };
        }
      };

      if (needStage1) {
        await doRefreshClaim();
      }

      const shouldRedeemNow = Boolean(
        claimRef.current &&
        (force ||
          !activeTokenRef.current ||
          currentExpiresTokenAtRef.current < now + PROACTIVE_RENEW_THRESHOLD_SEC),
      );

      if (shouldRedeemNow) {
        let res = await doRedeem();
        if (!res.ok && res.isClaimExpired && !renewalRejectedRef.current) {
          const refreshed = await doRefreshClaim();
          if (refreshed) {
            res = await doRedeem();
          }
        }
        if (res.ok) {
          rotated = true;
        } else {
          failed = true;
          lastFailureAtRef.current = Date.now();
        }
      }

      return { rotated, attempted, failed };
    };

    const promise = run().finally(() => {
      inFlightRef.current = null;
    });
    inFlightRef.current = promise;
    return promise;
  }, []);

  return { activeTokenRef, checkAndRotateToken };
}
