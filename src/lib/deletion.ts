/**
 * An account deletion that has had no answer (review-6w10 m-1). Signing in cancels a deletion, so while one is
 * open here an ended session never says "please sign in again". Memory only; forgotten at the next sign-in,
 * on a refusal, on a received answer, or on reload.
 */
import { formatDate } from './appointments';

export const deletion = {
  receipt: null as string | null,
  /** The session module has already asked about this receipt. */
  asked: false,
  /** Set by the session module: tells the other windows that a deletion is open or was refused, naming nobody. */
  tell: null as ((news: DeletionNews) => void) | null,
};
export type DeletionNews = 'deleting' | 'kept';

/** The request is leaving now. */
export function openDeletion(receipt: string): void {
  deletion.receipt = receipt;
  deletion.asked = false;
  deletion.tell?.('deleting');
}

export function forgetDeletion(): void {
  deletion.receipt = null;
  deletion.asked = false;
}

/** The server refused the request: nothing is scheduled. */
export function refuseDeletion(): void {
  forgetDeletion();
  deletion.tell?.('kept');
}

export const DELETION_NOT_CONFIRMED = 'We could not confirm that your deletion request was received. Check your email or messages. If it was received, signing in cancels it.';
/** For another window of this browser, which only knows that a deletion was asked for. */
export const DELETION_ELSEWHERE = 'An account deletion was asked for in this browser. Check your email or messages before you sign in again: signing in cancels a deletion.';
export const deletionScheduled = (on: string) => `Your account is scheduled for deletion on ${formatDate(on)}. You are signed out on every device. Sign in before then to keep it.`;
