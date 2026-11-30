import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
	DEFAULT_CHARSET,
	DEFAULT_MAIL_LIMITS,
	buildRfc822Message,
	decodeBytes,
	decodeStrict,
	decodeUnlabelled,
	hasNonAscii,
	normalizeCharsetLabel,
	parseInboundMail,
} from "../dist/unit.mjs";

/**
 * OPS-061 Chinese charset regression.
 *
 * All bytes below are real GB2312/GBK sequences produced from the characters
 * named in each comment; nothing is a UTF-8 string merely labelled as GBK.
 * Every address and subject is synthetic.
 */

const LIMITS = DEFAULT_MAIL_LIMITS;

// 中文
const GBK_ZHONGWEN = [0xd6, 0xd0, 0xce, 0xc4];
// 测试主题
const GBK_CESHI_ZHUTI = [0xb2, 0xe2, 0xca, 0xd4, 0xd6, 0xf7, 0xcc, 0xe2];
// 测试.txt
const GBK_CESHI_TXT = [0xb2, 0xe2, 0xca, 0xd4, 0x2e, 0x74, 0x78, 0x74];
// 报告.pdf
const GBK_BAOGAO_PDF = [0xb1, 0xa8, 0xb8, 0xe6, 0x2e, 0x70, 0x64, 0x66];

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const pct = (bytes) => bytes.map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join("");

/** Builds a message whose header block is ASCII and whose body is raw bytes. */
const rawMessage = (headers, body) =>
	Buffer.concat([
		Buffer.from(headers.join("\r\n") + "\r\n\r\n", "latin1"),
		Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"),
	]);

const textMessage = (contentType, body, extra = []) =>
	rawMessage([
		"From: sender@163.com",
		"To: alpha@tomlab.cn",
		...extra,
		`Content-Type: ${contentType}`,
		"Content-Transfer-Encoding: 8bit",
	], body);

const attachmentMessage = (dispositionLine) =>
	rawMessage([
		"From: sender@163.com",
		"To: alpha@tomlab.cn",
		"Subject: t",
		'Content-Type: multipart/mixed; boundary="b"',
	], [
		"--b", 'Content-Type: text/plain; charset="utf-8"', "", "body",
		"--b",
		"Content-Type: application/octet-stream",
		dispositionLine,
		"Content-Transfer-Encoding: base64", "",
		Buffer.from("data").toString("base64"),
		"--b--", "",
	].join("\r\n"));

const filenameOf = async (line) => {
	const mail = await parseInboundMail(attachmentMessage(line), LIMITS);
	return mail.attachments[0]?.filename;
};

test("charset labels that Chinese clients emit all resolve to a GB decoder", () => {
	for (const label of ["gb2312", "GB2312", "gbk", "x-gbk", "gb18030", "GB_2312-80", "csgb2312"]) {
		assert.equal(normalizeCharsetLabel(label), label.toLowerCase(), label);
	}
	// Labels WHATWG rejects used to fall back to UTF-8 and produce U+FFFD.
	for (const label of ["cp936", "ms936", "windows-936", "euc-cn", "gb2312-80"]) {
		assert.equal(normalizeCharsetLabel(label), "gbk", label);
	}
	assert.equal(normalizeCharsetLabel(null), DEFAULT_CHARSET);
	assert.equal(normalizeCharsetLabel("  "), DEFAULT_CHARSET);
	// Unknown labels are passed through so decoding can fail explicitly.
	assert.equal(normalizeCharsetLabel("x-unknown"), "x-unknown");
});

test("a declared GBK body is decoded by its declaration, not by UTF-8 guessing", async () => {
	for (const charset of ["gb2312", "gbk", "gb18030", "x-gbk", "cp936"]) {
		const mail = await parseInboundMail(
			textMessage(`text/plain; charset="${charset}"`, Buffer.from(GBK_ZHONGWEN)),
			LIMITS,
		);
		assert.equal(mail.text, "中文", charset);
	}
	// Uppercase and the historical GB_2312-80 spelling are equally valid.
	for (const charset of ["GB2312", "GB_2312-80"]) {
		const mail = await parseInboundMail(
			textMessage(`text/plain; charset="${charset}"`, Buffer.from(GBK_ZHONGWEN)),
			LIMITS,
		);
		assert.equal(mail.text, "中文", charset);
	}
	// HTML parts follow the same rule.
	const html = await parseInboundMail(
		textMessage('text/html; charset="gbk"', Buffer.from([...GBK_ZHONGWEN])),
		LIMITS,
	);
	assert.equal(html.html, "中文");
});

test("a UTF-8 body stays correct while a GBK one is never double-decoded", async () => {
	const utf8 = Buffer.from("中文", "utf8");
	const mail = await parseInboundMail(
		textMessage('text/plain; charset="utf-8"', utf8),
		LIMITS,
	);
	assert.equal(mail.text, "中文");

	// GBK bytes are also valid UTF-8 byte pairs for other code points; preferring
	// UTF-8 here would silently produce plausible but wrong characters.
	assert.equal(decodeBytes(new Uint8Array(GBK_ZHONGWEN), "gbk"), "中文");
	assert.notEqual(decodeBytes(new Uint8Array(GBK_ZHONGWEN), "utf-8"), "中文");
});

test("a body with no declared charset uses the GB18030 best effort", async () => {
	const mail = await parseInboundMail(
		textMessage("text/plain", Buffer.from(GBK_ZHONGWEN)),
		LIMITS,
	);
	assert.equal(mail.text, "中文");
	assert.equal(decodeUnlabelled(new Uint8Array(GBK_ZHONGWEN)), "中文");
	assert.equal(decodeUnlabelled(new Uint8Array(Buffer.from("中文", "utf8"))), "中文");
	assert.equal(decodeUnlabelled(new Uint8Array([0x41, 0x42])), "AB");
});

test("strict decoding reports failure instead of substituting replacement characters", () => {
	assert.equal(decodeStrict(new Uint8Array(Buffer.from("中文", "utf8")), "utf-8"), "中文");
	// Lone 0xE9 is not valid UTF-8, so a strict decoder must refuse it.
	assert.equal(decodeStrict(new Uint8Array([0x43, 0x61, 0x66, 0xe9]), "utf-8"), null);
	assert.equal(decodeStrict(new Uint8Array([0x41]), "not-a-charset"), null);
	// A declared-but-unusable body still yields text rather than nothing.
	assert.match(decodeBytes(new Uint8Array([0x43, 0x61, 0x66, 0xe9]), "utf-8"), /^Caf/);
});

test("RFC 2047 GBK subjects decode in both B and Q encodings", async () => {
	const qEncoded = GBK_CESHI_ZHUTI
		.map((byte) => "=" + byte.toString(16).toUpperCase())
		.join("");
	const cases = [
		`=?GBK?B?${b64(GBK_CESHI_ZHUTI)}?=`,
		`=?gb2312?B?${b64(GBK_CESHI_ZHUTI)}?=`,
		`=?gb18030?B?${b64(GBK_CESHI_ZHUTI)}?=`,
		`=?GBK?Q?${qEncoded}?=`,
	];
	for (const subject of cases) {
		const mail = await parseInboundMail(
			textMessage('text/plain; charset="utf-8"', "hello", [`Subject: ${subject}`]),
			LIMITS,
		);
		assert.equal(mail.subject, "测试主题", subject);
	}
	// Adjacent words keep their space-free joining rule.
	const split = await parseInboundMail(
		textMessage('text/plain; charset="utf-8"', "hello", [
			`Subject: =?GBK?B?${b64(GBK_CESHI_ZHUTI.slice(0, 4))}?= =?GBK?B?${b64(GBK_CESHI_ZHUTI.slice(4))}?=`,
		]),
		LIMITS,
	);
	assert.equal(split.subject, "测试主题");
});

test("a raw 8-bit GBK subject from a legacy client no longer becomes mojibake", async () => {
	const raw = Buffer.concat([
		Buffer.from("From: sender@163.com\r\nTo: alpha@tomlab.cn\r\nSubject: ", "latin1"),
		Buffer.from(GBK_CESHI_ZHUTI),
		Buffer.from('\r\nContent-Type: text/plain; charset="utf-8"\r\n\r\nhello', "latin1"),
	]);
	const mail = await parseInboundMail(raw, LIMITS);
	assert.equal(mail.subject, "测试主题");
});

test("GBK attachment names decode from encoded words, RFC 2231 and raw bytes", async () => {
	assert.equal(
		await filenameOf(`Content-Disposition: attachment; filename="=?GBK?B?${b64(GBK_CESHI_TXT)}?="`),
		"测试.txt",
	);
	assert.equal(
		await filenameOf(`Content-Disposition: attachment; filename="=?gb2312?B?${b64(GBK_BAOGAO_PDF)}?="`),
		"报告.pdf",
	);
	// RFC 2231 single segment, with and without the charset prefix.
	assert.equal(
		await filenameOf(`Content-Disposition: attachment; filename*=GBK''${pct(GBK_CESHI_TXT)}`),
		"测试.txt",
	);
	assert.equal(
		await filenameOf(`Content-Disposition: attachment; filename*=${pct(GBK_CESHI_TXT)}`),
		"测试.txt",
	);
	// Continuations, declared out of order, and one split mid-character.
	assert.equal(
		await filenameOf(
			`Content-Disposition: attachment; filename*1*=${pct(GBK_CESHI_TXT.slice(3))};`
			+ ` filename*0*=GBK''${pct(GBK_CESHI_TXT.slice(0, 3))}`,
		),
		"测试.txt",
	);
	assert.equal(
		await filenameOf(
			`Content-Disposition: attachment; filename*0*=GBK''${pct(GBK_CESHI_TXT.slice(0, 1))};`
			+ ` filename*1*=${pct(GBK_CESHI_TXT.slice(1))}`,
		),
		"测试.txt",
	);
	// A raw GBK filename with no encoding at all.
	assert.equal(
		await filenameOf(`Content-Disposition: attachment; filename="${Buffer.from(GBK_CESHI_TXT).toString("latin1")}"`),
		"测试.txt",
	);
});

test("RFC 2231 handling stays strict about names that are not continuations", async () => {
	// A literal star inside a value is not a marker.
	assert.equal(await filenameOf('Content-Disposition: attachment; filename="a*b.txt"'), "a*b.txt");
	// A continuation that does not start at 0 cannot be assembled.
	assert.equal(
		await filenameOf(`Content-Disposition: attachment; filename*1*=GBK''${pct(GBK_CESHI_TXT)}`),
		"attachment",
	);
	// A four-digit index is not a valid RFC 2231 section.
	assert.equal(
		await filenameOf(`Content-Disposition: attachment; filename*1234*=GBK''${pct(GBK_CESHI_TXT)}`),
		"attachment",
	);
});

test("a long Chinese subject is folded into RFC 2047 words that stay within limits", async () => {
	const subject = "关于第三季度工作总结与下一步计划的详细说明请查收附件并及时回复谢谢";
	const raw = buildRfc822Message({
		from: "me@tomlab.cn",
		to: [{ name: "", address: "you@163.com" }],
		cc: [], bcc: [], subject, text: "hello", html: null,
	}, { messageId: "<x@tomlab.cn>", now: 1_795_000_000_000 });

	const lines = raw.split("\r\n");
	for (const line of lines) {
		assert.ok(line.length <= 78, `line too long (${line.length}): ${line}`);
	}
	const words = (raw.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? []);
	assert.ok(words.length > 1, "a 90-byte subject must span several words");
	for (const word of words) assert.ok(word.length <= 75, word);

	// The folded header is still one logical value for a reader.
	const parsed = await parseInboundMail(Buffer.from(raw, "utf8"), LIMITS);
	assert.equal(parsed.subject, subject);
});

test("a long Chinese display name folds without splitting an address", async () => {
	const name = "张三的非常非常长的中文显示名称用来测试折叠行为是否正确处理";
	const raw = buildRfc822Message({
		from: "me@tomlab.cn",
		to: [{ name, address: "zhangsan@163.com" }],
		cc: [], bcc: [], subject: "hi", text: "hello", html: null,
	}, { messageId: "<y@tomlab.cn>", now: 1_795_000_000_000 });

	for (const line of raw.split("\r\n")) {
		assert.ok(line.length <= 78, `line too long (${line.length}): ${line}`);
	}
	// The address must never be separated from its own display name by a fold.
	assert.doesNotMatch(raw, /<\s*\r\n/);

	const parsed = await parseInboundMail(Buffer.from(raw, "utf8"), LIMITS);
	assert.equal(parsed.to[0]?.name, name);
	assert.equal(parsed.to[0]?.address, "zhangsan@163.com");
});

test("folding still cannot smuggle a new header or a second recipient", async () => {
	const raw = buildRfc822Message({
		from: "me@tomlab.cn",
		to: [{ name: "张三\r\nBcc: attacker@example.net", address: "zhangsan@163.com" }],
		cc: [], bcc: [],
		subject: "会议\r\nX-Evil: 1", text: "hello", html: null,
	}, { messageId: "<z@tomlab.cn>", now: 1_795_000_000_000 });

	assert.doesNotMatch(raw, /X-Evil/);
	assert.doesNotMatch(raw, /Bcc:/);
	const parsed = await parseInboundMail(Buffer.from(raw, "utf8"), LIMITS);
	assert.equal(parsed.to.length, 1);
	assert.equal(parsed.subject, "会议 X-Evil: 1");
});

test("the non-ASCII helper treats control characters as needing encoding", () => {
	assert.equal(hasNonAscii("plain ascii"), false);
	assert.equal(hasNonAscii("中文"), true);
	assert.equal(hasNonAscii("a\nb"), true);
});
