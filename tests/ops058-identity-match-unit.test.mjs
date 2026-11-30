import assert from "node:assert/strict";
import test from "node:test";
import { identityMatchesAddress } from "../dist/unit.mjs";

/**
 * Table-driven cases, matching the style of `s7e-unit.test.mjs`: repeated
 * assertion lines are collapsed into one loop so the file carries the
 * behaviour, not boilerplate.
 */
const ACCEPTED = [
	// 163 / 126 / QQ / 139 authenticate with the whole address.
	["user@163.com", "user@163.com"],
	["User@163.com", "user@163.com"],
	["  user@163.com  ", " USER@163.com "],
	// 189 documents "仅输入 @ 前面的部分", so the local part is also valid.
	["13800138000@189.cn", "13800138000"],
	["13800138000@189.cn", "13800138000@189.cn"],
];

const REJECTED = [
	// A local-part login for a different mailbox.
	["13800138000@189.cn", "13900139000"],
	["alice@example.com", "bob"],
	// A login carrying another domain would authenticate one account and claim
	// another, so the same local part is not enough.
	["alice@example.com", "alice@other.com"],
	["alice@189.cn", "alice@139.com"],
	// Empty and malformed input fails closed.
	["", ""],
	["alice@example.com", ""],
	["", "alice"],
	["no-at-sign", "no-at-sign"],
	["@example.com", "@example.com"],
	["alice@", "alice@"],
	["a@b@c.com", "a@b@c.com"],
	// Controls and whitespace would reach an IMAP/SMTP command line.
	["alice@example.com", "alice\r\nA1 DELETE INBOX"],
	["alice@example.com", "ali ce"],
	// Prefix and suffix matches are not the same mailbox.
	["alice@example.com", "alic"],
	["alice@example.com", "alice2"],
	["alice@example.com", "alice@example.com.evil"],
];

test("identity matching accepts the full address or exactly its local part", () => {
	for (const [address, username] of ACCEPTED) {
		assert.equal(identityMatchesAddress(address, username), true, `${address} / ${username}`);
	}
});

test("identity matching rejects every other login, malformed input and injection", () => {
	for (const [address, username] of REJECTED) {
		assert.equal(identityMatchesAddress(address, username), false, `${address} / ${username}`);
	}
});
