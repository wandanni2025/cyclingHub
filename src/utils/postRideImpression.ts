/**
 * Show-once-per-ride impression persistence helper for the Dashboard post-ride AI Coach greeting.
 * Scoped per userId so multi-account switching on the same browser never collides.
 */

export const POST_RIDE_SEEN_KEY_PREFIX = 'cyclinghub:post_ride_seen:';

export function getPostRideSeenKey(userId: string): string {
  return `${POST_RIDE_SEEN_KEY_PREFIX}${String(userId || '').trim()}`;
}

export function readLastImpressedRideId(
  userId: string | null | undefined,
  storage?: Pick<Storage, 'getItem'> | null
): string | null {
  const cleanUser = String(userId || '').trim();
  if (!cleanUser) return null;
  const store = storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!store) return null;
  try {
    const raw = store.getItem(getPostRideSeenKey(cleanUser));
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed || null;
  } catch {
    return null;
  }
}

export function writeLastImpressedRideId(
  userId: string | null | undefined,
  rideId: string | null | undefined,
  storage?: Pick<Storage, 'setItem'> | null
): boolean {
  const cleanUser = String(userId || '').trim();
  const cleanRide = String(rideId || '').trim();
  if (!cleanUser || !cleanRide) return false;
  const store = storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!store) return false;
  try {
    store.setItem(getPostRideSeenKey(cleanUser), cleanRide);
    return true;
  } catch {
    return false;
  }
}

export function shouldShowPostRideHook(
  latestRideId: string | null | undefined,
  lastImpressedRideId: string | null | undefined
): boolean {
  const cleanRide = String(latestRideId || '').trim();
  if (!cleanRide) return false;
  const cleanSeen = String(lastImpressedRideId || '').trim();
  return cleanRide !== cleanSeen;
}
