import assert from "node:assert/strict";
import test from "node:test";
import { identityMatchesAddress } from "../dist/unit.mjs";

test("a full-address login matches the same address", () => {
	// 163 / 126 / QQ / 139 authenticate with the whole address.
	assert.equal(identityMatchesAddress("user@163.com", "user@163.com"), true);
	assert.equal(identityMatchesAddress("User@163.com", "user@163.com"), true);
	assert.equal(identityMatchesAddress("  user@163.com  ", " USER@163.com "), true);
});

test("a local-part login matches only its own mailbox", () => {
	// 189 documents "仅输入 @ 前面的部分".
	assert.equal(identityMatchesAddress("13800138000@189.cn", "13800138000"), true);
	assert.equal(identityMatchesAddress("13800138000@189.cn", "13800138000@189.cn"), true);
});

test("a local-part login for a different mailbox is rejected", () => {
	assert.equal(identityMatchesAddress("13800138000@189.cn", "13900139000"), false);
	assert.equal(identityMatchesAddress("alice@example.com", "bob"), false);
});

test("a login carrying another domain is rejected even with the same local part", () => {
	// Prevents authenticating one account and claiming another.
	assert.equal(identityMatchesAddress("alice@example.com", "alice@other.com"), false);
	assert.equal(identityMatchesAddress("alice@189.cn", "alice@139.com"), false);
});

test("empty, malformed and control-character inputs fail closed", () => {
	assert.equal(identityMatchesAddress("", ""), false);
	assert.equal(identityMatchesAddress("alice@example.com", ""), false);
	assert.equal(identityMatchesAddress("", "alice"), false);
	assert.equal(identityMatchesAddress("no-at-sign", "no-at-sign"), false);
	assert.equal(identityMatchesAddress("@example.com", "@example.com"), false);
	assert.equal(identityMatchesAddress("alice@", "alice@"), false);
	assert.equal(identityMatchesAddress("a@b@c.com", "a@b@c.com"), false);
	assert.equal(identityMatchesAddress("alice@example.com", "alice\r\nA1 DELETE INBOX"), false);
	assert.equal(identityMatchesAddress("alice@example.com", "ali ce"), false);
});

test("the local part comparison does not accept a prefix or suffix", () => {
	assert.equal(identityMatchesAddress("alice@example.com", "alic"), false);
	assert.equal(identityMatchesAddress("alice@example.com", "alice2"), false);
	assert.equal(identityMatchesAddress("alice@example.com", "alice@example.com.evil"), false);
});
