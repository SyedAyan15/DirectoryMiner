import { config } from '../config.js';
import { sleep } from './browser.js';

/**
 * Serialised, jittered pacing. Both sites will rate-limit (and Clutch sits
 * behind Cloudflare), so requests go out one at a time with a human-ish gap.
 * Slow is the feature: a run that finishes in 20 minutes and keeps working
 * beats one that finishes in 2 and gets the IP blocked.
 */
export class Throttle {
  private last = 0;
  private consecutiveSlowdowns = 0;

  constructor(
    private minDelayMs = config.throttle.minDelayMs,
    private jitterMs = config.throttle.jitterMs,
  ) {}

  async wait() {
    const penalty = this.consecutiveSlowdowns * 5_000;
    const target = this.minDelayMs + Math.random() * this.jitterMs + penalty;
    const elapsed = Date.now() - this.last;
    if (elapsed < target) await sleep(target - elapsed);
    this.last = Date.now();
  }

  /** Call after a 429/403/challenge: the next waits get progressively longer. */
  backoff() {
    this.consecutiveSlowdowns = Math.min(this.consecutiveSlowdowns + 1, 6);
  }

  /** Call after a clean page: slowly return to normal pace. */
  ok() {
    if (this.consecutiveSlowdowns > 0) this.consecutiveSlowdowns--;
  }
}
