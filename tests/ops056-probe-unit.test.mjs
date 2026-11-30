import assert from "node:assert/strict";
import test from "node:test";
import {
	PRESETS,
	addressShape,
	authMechanismsFrom,
	capabilityTokens,
	classifyImapFailure,
	isPreflightBlocked,
	parseCustomTarget,
	quoteImapArg,
	readTagged,
	toBase64,
} from "../scripts/probe-imap-smtp-lib.mjs";

test("capabilityTokens collects every untagged CAPABILITY line", () => {
	assert.deepEqual(capabilityTokens(["* CAPABILITY IMAP4rev1 ID STARTTLS", "* OK done"]), [
		"IMAP4REV1",
		"ID",
		"STARTTLS",
	]);
	assert.deepEqual(capabilityTokens([]), []);
});

test("authMechanismsFrom falls back to the greeting when AUTH= is absent", () => {
	// 139 broadcasts no AUTH= at all; 163 broadcasts only XOAUTH2 while the
	// greeting also advertises it. Both shapes must not crash the probe.
	assert.deepEqual(authMechanismsFrom(["IMAP4REV1", "ID"], "* OK RICHINFO System IMap Server Ready"), []);
	assert.deepEqual(
		authMechanismsFrom(["AUTH=XOAUTH2"], "* OK Coremail System IMap Server Ready"),
		["XOAUTH2"],
	);
	assert.deepEqual(authMechanismsFrom([], "* OK [CAPABILITY AUTH=PLAIN AUTH=LOGIN] ready"), ["PLAIN"]);
});

test("classifyImapFailure maps Unsafe Login to a fixed class", () => {
	assert.equal(
		classifyImapFailure('a3 NO SELECT Unsafe Login. Please contact kefu@188.com for help'),
		"unsafe_login",
	);
	assert.equal(classifyImapFailure("a2 NO LOGIN failed"), "login_failed");
	assert.equal(classifyImapFailure(null), null);
	// Server prose must never leak: the result is a fixed token.
	assert.equal(classifyImapFailure("a3 BAD something unexpected"), "other");
});

test("quoteImapArg refuses CR/LF and escapes quotes and backslashes", () => {
	assert.equal(quoteImapArg("user@example.com"), '"user@example.com"');
	assert.equal(quoteImapArg('a"b\\c'), '"a\\"b\\\\c"');
	assert.equal(quoteImapArg("a\r\nb"), null);
	assert.equal(quoteImapArg("a\nb"), null);
});

test("toBase64 encodes UTF-8 bytes rather than code units", () => {
	const expected = globalThis.Buffer.from("\u0000user\u0000pass", "utf8").toString("base64");
	assert.equal(toBase64("\u0000user\u0000pass"), expected);
});

test("addressShape classifies without echoing the address", () => {
	assert.equal(addressShape("13800138000@139.com"), "full_address");
	assert.equal(addressShape("13800138000"), "local_part");
	assert.equal(addressShape(""), "absent");
});

test("readTagged stops at the tagged line and records its status", () => {
	const script = ["* 2 EXISTS", "a1 OK capability completed"];
	const readLine = async () => script.shift() ?? null;
	return readTagged(readLine, "a1").then((result) => {
		assert.equal(result.status, "OK");
		assert.deepEqual(result.lines, ["* 2 EXISTS"]);
	});
});

test("readTagged reports NO with the fixed failure line", async () => {
	const script = ["a3 NO SELECT Unsafe Login."];
	const readLine = async () => script.shift() ?? null;
	const result = await readTagged(readLine, "a3");
	assert.equal(result.status, "NO");
	assert.equal(classifyImapFailure(result.tagged), "unsafe_login");
});

test("isPreflightBlocked tolerates one blocked SMTP port when another works", () => {
	const base = {
		imap: { problems: [] },
		smtp: {
			attempts: [
				{ reachable: true, problems: [] },
				{ reachable: false, problems: ["connect_failed:smtp_connect:connect_timeout"] },
			],
		},
	};
	// 163/126 answer on 465 and never greet on 587; that is not a blocker.
	assert.equal(isPreflightBlocked(base), false);
	assert.equal(
		isPreflightBlocked({ ...base, smtp: { attempts: [{ reachable: false, problems: ["x"] }] } }),
		true,
	);
	assert.equal(isPreflightBlocked({ ...base, imap: { problems: ["id_not_advertised"] } }), true);
});

test("presets cover the requested Chinese providers and exclude Alibaba Mail", () => {
	assert.deepEqual(PRESETS["139"].imap, ["imap.139.com", 993]);
	assert.deepEqual(PRESETS["189"].imap, ["imap.189.cn", 993]);
	assert.deepEqual(PRESETS["163"].imap, ["imap.163.com", 993]);
	assert.deepEqual(PRESETS.qq.imap, ["imap.qq.com", 993]);
	assert.equal(Object.keys(PRESETS).some((name) => name.includes("ali")), false);
	// 465 is the documented submission port for every Chinese provider here.
	for (const name of ["163", "126", "qq", "139", "189"]) {
		assert.equal(PRESETS[name].smtp[0][1], 465);
	}
});

test("parseCustomTarget accepts only the product allowlist ports", () => {
	// The generic path is the point: an unlisted server must be probeable
	// without adding a preset, but never on a port the product rejects.
	assert.deepEqual(parseCustomTarget("imap", "mail.example.com:993"), [
		"mail.example.com",
		993,
		"implicit",
	]);
	assert.deepEqual(parseCustomTarget("imap", "mail.example.com:143"), [
		"mail.example.com",
		143,
		"starttls",
	]);
	assert.deepEqual(parseCustomTarget("smtp", "Mail.Example.com:465"), [
		"mail.example.com",
		465,
		"implicit",
	]);
	assert.deepEqual(parseCustomTarget("smtp", "mail.example.com:587"), [
		"mail.example.com",
		587,
		"starttls",
	]);
	assert.equal(parseCustomTarget("imap", "mail.example.com:996"), null);
	assert.equal(parseCustomTarget("smtp", "mail.example.com:25"), null);
	assert.equal(parseCustomTarget("smtp", "no-port.example.com"), null);
	assert.equal(parseCustomTarget("imap", ":993"), null);
});
