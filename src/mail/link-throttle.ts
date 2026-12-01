/**
 * Rate limits for IMAP/SMTP link attempts (OPS-062).
 *
 * CREDENTIAL-SECURITY-CONTRACT §5.4 distinguishes two surfaces:
 *
 *   - a *connectivity test* (a "test connection" button) is capped at 10 per
 *     account and 3 per (account, target) per hour;
 *   - a *binding submission* — the user has already typed the credential — may
 *     report `provider_auth_failed`, and is bounded by the per-account limit
 *     plus the global per-target limit.
 *
 * Only the binding submission exists in this codebase, so this module implements
 * that second rule set. The limits are the contract's numbers, not invented ones.
 *
 * Rules are pure functions so the arithmetic is testable without D1, and one
 * repository so the MCP tool and the Web form share the same counters. Hosts are
 * user data: they key rows but are never logged, returned or echoed.
 */

export const LINK_LIMIT_PER_ACCOUNT_HOUR = 10;
export const LINK_LIMIT_PER_TARGET_GLOBAL_HOUR = 10;

export const LINK_WINDOW_MS = 60 * 60 * 1000;

/** A scope with its ceiling; `key` is what D1 stores. */
export type LinkScope = { key: string; limit: number };

export type LinkCounter = { scope: string; windowStartedAt: number; attempts: number };

/**
 * Scopes for one attempt. Hostnames are lowercased because they are
 * case-insensitive, so `IMAP.QQ.com` and `imap.qq.com` must share a counter.
 * Both endpoints count against the per-target ceiling: an attacker probing one
 * SMTP host through many accounts must hit the same limit.
 */
export function linkScopes(input: {
	accountId: string;
	imapHost: string;
	smtpHost: string;
}): LinkScope[] {
	const targets = new Set([
		input.imapHost.trim().toLowerCase(),
		input.smtpHost.trim().toLowerCase(),
	]);
	return [
		{ key: `account:${input.accountId}`, limit: LINK_LIMIT_PER_ACCOUNT_HOUR },
		...[...targets].map((host) => ({
			key: `target-global:${host}`,
			limit: LINK_LIMIT_PER_TARGET_GLOBAL_HOUR,
		})),
	];
}

/**
 * Decides whether an attempt may proceed. A counter whose window has expired
 * counts as zero, so no separate reset step is needed.
 */
export function isLinkAllowed(
	counters: LinkCounter[],
	scopes: LinkScope[],
	now: number,
): boolean {
	for (const scope of scopes) {
		const counter = counters.find((entry) => entry.scope === scope.key);
		if (!counter) continue;
		const expired = now - counter.windowStartedAt >= LINK_WINDOW_MS;
		if (!expired && counter.attempts >= scope.limit) return false;
	}
	return true;
}

/**
 * Next counter state after one attempt. An expired or absent window restarts at
 * 1; otherwise the count advances. Returned for every scope so one write can
 * cover them all.
 */
export function advanceCounters(
	counters: LinkCounter[],
	scopes: LinkScope[],
	now: number,
): LinkCounter[] {
	return scopes.map((scope) => {
		const counter = counters.find((entry) => entry.scope === scope.key);
		if (!counter) return { scope: scope.key, windowStartedAt: now, attempts: 1 };
		const expired = now - counter.windowStartedAt >= LINK_WINDOW_MS;
		return expired
			? { scope: scope.key, windowStartedAt: now, attempts: 1 }
			: { scope: counter.scope, windowStartedAt: counter.windowStartedAt, attempts: counter.attempts + 1 };
	});
}

/** D1 access for the fixed-window counters. */
export class LinkThrottleRepository {
	constructor(private readonly db: D1Database) {}

	async read(scopes: LinkScope[]): Promise<LinkCounter[]> {
		if (scopes.length === 0) return [];
		const placeholders = scopes.map(() => "?").join(",");
		const result = await this.db
			.prepare(
				`SELECT scope, window_started_at, attempts
				 FROM imap_link_attempts WHERE scope IN (${placeholders})`,
			)
			.bind(...scopes.map((scope) => scope.key))
			.all<{ scope: string; window_started_at: number; attempts: number }>();
		return (result.results ?? []).map((row) => ({
			scope: row.scope,
			windowStartedAt: row.window_started_at,
			attempts: row.attempts,
		}));
	}

	async write(counters: LinkCounter[]): Promise<void> {
		if (counters.length === 0) return;
		await this.db.batch(
			counters.map((counter) =>
				this.db
					.prepare(
						`INSERT INTO imap_link_attempts (scope, window_started_at, attempts)
						 VALUES (?,?,?)
						 ON CONFLICT (scope) DO UPDATE SET
						 window_started_at = excluded.window_started_at,
						 attempts = excluded.attempts`,
					)
					.bind(counter.scope, counter.windowStartedAt, counter.attempts),
			),
		);
	}

	/** Removes windows that ended at least one full period ago. */
	async sweep(now: number): Promise<number> {
		const result = await this.db
			.prepare("DELETE FROM imap_link_attempts WHERE window_started_at <= ?")
			.bind(now - LINK_WINDOW_MS)
			.run();
		return result.meta?.changes ?? 0;
	}
}
