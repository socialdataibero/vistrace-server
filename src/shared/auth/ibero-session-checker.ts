import { Injectable, Logger } from '@nestjs/common';
import { iberoApiUrl } from '../../modules/ibero/ibero-api-url';

const ACTIVE_CACHE_MS = 60_000;
// If Ibero Data cannot be reached, a session confirmed this recently keeps working instead of logging everyone out.
const OUTAGE_GRACE_MS = 10 * 60_000;

/**
 * Asks Ibero Data whether the account behind a vistrace session is still active and its
 * sessions were not revoked (suspension, password change).
 */
@Injectable()
export class IberoSessionChecker {
  private readonly logger = new Logger(IberoSessionChecker.name);
  private readonly lastActive = new Map<string, number>();

  async isActive(sessionToken: string, now = Date.now()): Promise<boolean> {
    const confirmedAt = this.lastActive.get(sessionToken);
    if (confirmedAt !== undefined && now - confirmedAt < ACTIVE_CACHE_MS) return true;

    const base = iberoApiUrl();
    if (!base) return false;
    let active: boolean;
    try {
      const res = await fetch(`${base}/api/3/action/duckdb_check_session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: sessionToken }),
        signal: AbortSignal.timeout(5_000),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean } | null;
      active = res.ok && body?.success === true;
    } catch (err) {
      this.logger.warn(`cannot reach Ibero Data to check a session: ${(err as Error).message}`);
      return confirmedAt !== undefined && now - confirmedAt < OUTAGE_GRACE_MS;
    }

    if (active) this.lastActive.set(sessionToken, now);
    else this.lastActive.delete(sessionToken);
    this.sweep(now);
    return active;
  }

  private sweep(now: number): void {
    for (const [token, at] of this.lastActive) {
      if (now - at > OUTAGE_GRACE_MS) this.lastActive.delete(token);
    }
  }
}
