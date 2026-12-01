import assert from "node:assert/strict";
import test from "node:test";
import {
	LINK_LIMIT_PER_ACCOUNT_HOUR,
	LINK_LIMIT_PER_TARGET_GLOBAL_HOUR,
	LINK_WINDOW_MS,
	advanceCounters,
	isLinkAllowed,
	linkScopes,
} from "../dist/unit.mjs";

/**
 * OPS-062: the link endpoint must not be an unbounded password oracle.
 * These are the contract's rules (CREDENTIAL-SECURITY-CONTRACT §5.4) expressed
 * as pure functions; no network and no D1 are involved.
 */

const NOW = 1_795_000_000_000;
const INPUT = { accountId: "account-a", imapHost: "imap.qq.com", smtpHost: "smtp.qq.com" };

test("every attempt counts against the account and against both target hosts", () => {
	const scopes = linkScopes(INPUT);
	assert.deepEqual(scopes.map((scope) => scope.key).sort(), [
		"account:account-a",
		"target-global:imap.qq.com",
		"target-global:smtp.qq.com",
	]);
	assert.equal(scopes[0].limit, LINK_LIMIT_PER_ACCOUNT_HOUR);
	for (const scope of scopes.slice(1)) {
		assert.equal(scope.limit, LINK_LIMIT_PER_TARGET_GLOBAL_HOUR);
	}
});

test("hostnames are matched case-insensitively and identical endpoints collapse", () => {
	const mixed = linkScopes({ accountId: "a", imapHost: " IMAP.QQ.COM ", smtpHost: "smtp.qq.com" });
	assert.deepEqual(mixed.map((scope) => scope.key).sort(), [
		"account:a",
		"target-global:imap.qq.com",
		"target-global:smtp.qq.com",
	]);

	// One host serving both protocols must occupy exactly one counter.
	const shared = linkScopes({ accountId: "a", imapHost: "mail.example.com", smtpHost: "MAIL.example.com" });
	assert.deepEqual(shared.map((scope) => scope.key).sort(), [
		"account:a",
		"target-global:mail.example.com",
	]);
});

test("an absent counter allows the attempt and the first one starts a window", () => {
	const scopes = linkScopes(INPUT);
	assert.equal(isLinkAllowed([], scopes, NOW), true);
	const next = advanceCounters([], scopes, NOW);
	assert.deepEqual(next, scopes.map((scope) => ({
		scope: scope.key,
		windowStartedAt: NOW,
		attempts: 1,
	})));
});

test("the per-account ceiling stops the eleventh attempt in the same hour", () => {
	const scopes = linkScopes(INPUT);
	let counters = [];
	for (let attempt = 1; attempt <= LINK_LIMIT_PER_ACCOUNT_HOUR; attempt += 1) {
		assert.equal(isLinkAllowed(counters, scopes, NOW), true, `attempt ${attempt}`);
		counters = advanceCounters(counters, scopes, NOW);
	}
	assert.equal(isLinkAllowed(counters, scopes, NOW), false);
	assert.equal(
		counters.find((counter) => counter.scope === "account:account-a").attempts,
		LINK_LIMIT_PER_ACCOUNT_HOUR,
	);
});

test("a blocked attempt does not consume budget, so the window cannot creep", () => {
	const scopes = linkScopes(INPUT);
	let counters = [];
	for (let attempt = 0; attempt < LINK_LIMIT_PER_ACCOUNT_HOUR; attempt += 1) {
		counters = advanceCounters(counters, scopes, NOW);
	}
	const blocked = counters;
	assert.equal(isLinkAllowed(blocked, scopes, NOW), false);
	// Callers must not advance after a refusal; doing so would extend nothing but
	// would hide how many attempts actually ran.
	assert.equal(
		blocked.find((counter) => counter.scope === "account:account-a").attempts,
		LINK_LIMIT_PER_ACCOUNT_HOUR,
	);
});

test("a different account hitting the same host shares the global target ceiling", () => {
	const sharedHost = { imapHost: "imap.qq.com", smtpHost: "smtp.qq.com" };
	let counters = [];
	for (let attempt = 0; attempt < LINK_LIMIT_PER_TARGET_GLOBAL_HOUR; attempt += 1) {
		const scopes = linkScopes({ accountId: `account-${attempt}`, ...sharedHost });
		assert.equal(isLinkAllowed(counters, scopes, NOW), true, `attempt ${attempt}`);
		counters = advanceCounters(counters, scopes, NOW);
	}
	// A fresh account has its own budget but the host is now saturated.
	const freshAccount = linkScopes({ accountId: "account-new", ...sharedHost });
	assert.equal(isLinkAllowed(counters, freshAccount, NOW), false);
	assert.equal(
		counters.find((counter) => counter.scope === "target-global:imap.qq.com").attempts,
		LINK_LIMIT_PER_TARGET_GLOBAL_HOUR,
	);
});

test("a different host keeps its own budget", () => {
	const exhausted = advanceCounters([], linkScopes(INPUT), NOW);
	const otherHost = linkScopes({ accountId: "account-a", imapHost: "imap.163.com", smtpHost: "smtp.163.com" });
	assert.equal(isLinkAllowed(exhausted, otherHost, NOW), true);
});

test("the window expires exactly one hour after it started", () => {
	const scopes = linkScopes(INPUT);
	let counters = [];
	for (let attempt = 0; attempt < LINK_LIMIT_PER_ACCOUNT_HOUR; attempt += 1) {
		counters = advanceCounters(counters, scopes, NOW);
	}
	assert.equal(isLinkAllowed(counters, scopes, NOW + LINK_WINDOW_MS - 1), false);
	assert.equal(isLinkAllowed(counters, scopes, NOW + LINK_WINDOW_MS), true);

	const restarted = advanceCounters(counters, scopes, NOW + LINK_WINDOW_MS + 1);
	for (const counter of restarted) {
		assert.equal(counter.attempts, 1);
		assert.equal(counter.windowStartedAt, NOW + LINK_WINDOW_MS + 1);
	}
});

test("an expired window reported by storage still counts as zero without a reset step", () => {
	const scopes = linkScopes(INPUT);
	const stale = scopes.map((scope) => ({
		scope: scope.key,
		windowStartedAt: NOW - LINK_WINDOW_MS,
		attempts: 999,
	}));
	assert.equal(isLinkAllowed(stale, scopes, NOW), true);
	const advanced = advanceCounters(stale, scopes, NOW);
	assert.deepEqual(advanced, scopes.map((scope) => ({
		scope: scope.key,
		windowStartedAt: NOW,
		attempts: 1,
	})));
});
