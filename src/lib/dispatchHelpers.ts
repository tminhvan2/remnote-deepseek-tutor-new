import type { TutorRequestPayload } from './types';

export const MAX_ACTIVE_REQUEST_AGE_MS = 15_000;

/**
 * Pure guard: only auto-execute an incoming TutorRequestPayload if it is fresh
 * (dispatched moments ago by an explicit trigger) and has not already been
 * consumed by this or a previous mount of the DeepSeek Tutor sidebar.
 */
export function shouldConsumeIncomingRequest(
  request: TutorRequestPayload | null | undefined,
  lastLocalHandledId: number,
  lastSessionConsumedId: number | null | undefined,
  nowMs: number = Date.now(),
  maxAgeMs: number = MAX_ACTIVE_REQUEST_AGE_MS
): boolean {
  if (!request || typeof request.requestId !== 'number') {
    return false;
  }
  if (request.requestId === lastLocalHandledId) {
    return false;
  }
  if (typeof lastSessionConsumedId === 'number' && request.requestId === lastSessionConsumedId) {
    return false;
  }
  if (typeof request.createdAt !== 'number' || nowMs - request.createdAt > maxAgeMs) {
    return false;
  }
  return true;
}
