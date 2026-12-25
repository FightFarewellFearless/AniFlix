export interface ClaimApi {
  kind: string;
  claim: string;
  claimExpiresAt: number;
  redeemUrl: string;
  videoId: string;
  title: string;
  durationSec: number | null;
  viewerTier: string;
  maxHeight: number;
  renewalToken: string;
  progressToken?: string;
  playbackSessionId?: string;
  remainingMs?: number;
}
