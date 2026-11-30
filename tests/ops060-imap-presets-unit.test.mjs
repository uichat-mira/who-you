import assert from "node:assert/strict";
import test from "node:test";
import {
	CUSTOM_PRESET_ENTRY,
	IMAP_PRESETS,
	listImapPresets,
	resolveImapPreset,
} from "../dist/unit.mjs";

test("presets cover the requested Chinese providers and exclude Alibaba Mail", () => {
	const keys = IMAP_PRESETS.map((preset) => preset.key);
	assert.deepEqual(keys, ["163", "126", "qq", "139", "189"]);
	assert.equal(keys.some((key) => key.includes("ali")), false);
});

test("every preset uses an implicit-TLS IMAP port and SMTP 465", () => {
	// OPS-056 measured that only 465 answered for all five providers.
	for (const preset of IMAP_PRESETS) {
		assert.equal(preset.imapPort, 993, preset.key);
		assert.equal(preset.smtpPort, 465, preset.key);
		assert.ok(preset.imapHost.length > 0, preset.key);
		assert.ok(preset.smtpHost.length > 0, preset.key);
	}
});

test("only 189 expects the local part as the login name", () => {
	const localPart = IMAP_PRESETS.filter((preset) => preset.loginShape === "local_part");
	assert.deepEqual(localPart.map((preset) => preset.key), ["189"]);
	// 189 documents "仅输入 @ 前面的部分".
	assert.equal(resolveImapPreset("189").loginShape, "local_part");
	assert.equal(resolveImapPreset("163").loginShape, "address");
});

test("resolveImapPreset is case-insensitive and falls back to null for unknown keys", () => {
	assert.equal(resolveImapPreset("QQ").key, "qq");
	assert.equal(resolveImapPreset("  189  ").key, "189");
	assert.equal(resolveImapPreset("custom").key, "custom");
	assert.equal(resolveImapPreset("alibaba"), null);
	assert.equal(resolveImapPreset(""), null);
	assert.equal(resolveImapPreset(null), null);
});

test("the custom entry leaves hosts blank so the user must type them", () => {
	assert.equal(CUSTOM_PRESET_ENTRY.imapHost, "");
	assert.equal(CUSTOM_PRESET_ENTRY.smtpHost, "");
	// Ports still default to the allowlisted values.
	assert.equal(CUSTOM_PRESET_ENTRY.imapPort, 993);
	assert.equal(CUSTOM_PRESET_ENTRY.smtpPort, 465);
});

test("listImapPresets includes the generic entry last", () => {
	const all = listImapPresets();
	assert.equal(all.length, IMAP_PRESETS.length + 1);
	assert.equal(all[all.length - 1].key, "custom");
});
