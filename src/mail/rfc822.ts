import { encodeBase64Url } from "./base64url";
import type { DraftAddress } from "./draft";
import type { OutboundMail } from "./send";

/**
 * Minimal RFC 5322 builder for Gmail `users.messages.send` and SMTP submission.
 * Gmail accepts a base64url-encoded raw message; it does not need (and must not
 * receive) a sender envelope controlled by the caller, so `From` is always the
 * identity address already authorized for this mailbox.
 *
 * Non-ASCII text becomes RFC 2047 encoded words. Each word stays within the
 * 75-character limit and long values are split across several words on folded
 * continuation lines. Before OPS-061 a single 150-character word was emitted,
 * and strict readers truncated it — Chinese subjects arrived cut in half.
 */

const CRLF = "\r\n";
/** RFC 5322 recommends 78 characters per line. */
const MAX_LINE_LENGTH = 78;
/** RFC 2047: `=?UTF-8?B?` + payload + `?=` must stay within 75 characters. */
const MAX_ENCODED_WORD_LENGTH = 75;
const ENCODED_WORD_OVERHEAD = "=?UTF-8?B?".length + "?=".length;
const MAX_ENCODED_PAYLOAD = MAX_ENCODED_WORD_LENGTH - ENCODED_WORD_OVERHEAD;
const NON_ASCII = /[^\x20-\x7E]/;

const sanitize = (value: string): string => value.replace(/[\r\n]+/g, " ").trim();

const bytesToBinary = (bytes: Uint8Array): string => {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 8192) {
		binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
	}
	return binary;
};

const base64 = (value: string): string =>
	btoa(bytesToBinary(new TextEncoder().encode(value)));

/**
 * Splits a base64 payload into chunks whose length is a multiple of 4, so every
 * chunk decodes on its own as an encoded word.
 */
const splitPayload = (payload: string): string[] => {
	if (payload.length <= MAX_ENCODED_PAYLOAD) return [payload];
	const size = MAX_ENCODED_PAYLOAD - (MAX_ENCODED_PAYLOAD % 4);
	const chunks: string[] = [];
	for (let index = 0; index < payload.length; index += size) {
		chunks.push(payload.slice(index, index + size));
	}
	return chunks;
};

const encodedWords = (value: string): string[] =>
	splitPayload(base64(sanitize(value))).map((chunk) => `=?UTF-8?B?${chunk}?=`);

/**
 * Folds tokens over continuation lines. The first line carries `prefix`; every
 * later line starts with a single space. When even the first token does not fit
 * next to the field name, the name is emitted alone and the token continues on
 * the next line — RFC 5322 folding allows that, and it keeps each line within 78
 * characters without ever splitting an encoded word.
 */
const fold = (prefix: string, tokens: string[]): string => {
	const lines: string[] = [];
	let line = prefix;
	for (const token of tokens) {
		if (line === prefix) {
			if (prefix.length + token.length > MAX_LINE_LENGTH && token.length + 1 <= MAX_LINE_LENGTH) {
				lines.push(prefix.trimEnd());
				line = ` ${token}`;
				continue;
			}
			line += token;
			continue;
		}
		if (line.length + 1 + token.length > MAX_LINE_LENGTH) {
			lines.push(line);
			line = ` ${token}`;
			continue;
		}
		line += ` ${token}`;
	}
	lines.push(line);
	return lines.join(CRLF);
};

const headerValue = (prefix: string, value: string): string =>
	fold(prefix, NON_ASCII.test(value) ? encodedWords(value) : value.split(" ").filter(Boolean));

/**
 * A display name may be non-ASCII; the address itself never is. A nameless
 * mailbox stays a bare address, and an address with a display name uses the
 * angle-addr form. The trailing comma is glued to the last token so folding can
 * never leave an address separator on its own line.
 */
const addressTokens = (entry: DraftAddress): string[] => {
	const address = sanitize(entry.address);
	const name = sanitize(entry.name);
	if (!name) return [address];
	const tokens = NON_ASCII.test(name) ? encodedWords(name) : name.split(" ").filter(Boolean);
	return [...tokens, `<${address}>`];
};

const addressHeader = (prefix: string, entries: DraftAddress[]): string => {
	const tokens: string[] = [];
	entries.forEach((entry, index) => {
		const last = index === entries.length - 1;
		const parts = addressTokens(entry);
		if (!last) parts[parts.length - 1] = `${parts[parts.length - 1]},`;
		tokens.push(...parts);
	});
	return fold(prefix, tokens);
};

const base64Body = (value: string): string =>
	base64(value)
		.replace(/(.{76})/g, `$1${CRLF}`)
		.replace(new RegExp(`${CRLF}$`), "");

const domainOf = (address: string): string => {
	const at = address.lastIndexOf("@");
	return at >= 0 ? sanitize(address.slice(at + 1)) : "who-you.invalid";
};

export type Rfc822Options = {
	now?: number;
	/** Test seam; production always generates a random Message-ID. */
	messageId?: string;
};

export function buildRfc822Message(
	message: OutboundMail,
	options: Rfc822Options = {},
): string {
	const domain = domainOf(message.from);
	const messageId =
		options.messageId ??
		`<${encodeBase64Url(crypto.getRandomValues(new Uint8Array(16)))}@${domain}>`;
	const date = new Date(options.now ?? Date.now()).toUTCString();

	const headers = [
		`Date: ${date}`,
		`Message-ID: ${messageId}`,
		`From: ${sanitize(message.from)}`,
		addressHeader("To: ", message.to),
		message.cc.length ? addressHeader("Cc: ", message.cc) : "",
		message.bcc.length ? addressHeader("Bcc: ", message.bcc) : "",
		headerValue("Subject: ", message.subject),
		"MIME-Version: 1.0",
	].filter(Boolean);

	if (!message.html) {
		return [
			...headers,
			'Content-Type: text/plain; charset="utf-8"',
			"Content-Transfer-Encoding: base64",
			"",
			base64Body(message.text),
		].join(CRLF);
	}

	const boundary = `who-you-${encodeBase64Url(crypto.getRandomValues(new Uint8Array(12)))}`;
	return [
		...headers,
		`Content-Type: multipart/alternative; boundary="${boundary}"`,
		"",
		`--${boundary}`,
		'Content-Type: text/plain; charset="utf-8"',
		"Content-Transfer-Encoding: base64",
		"",
		base64Body(message.text),
		`--${boundary}`,
		'Content-Type: text/html; charset="utf-8"',
		"Content-Transfer-Encoding: base64",
		"",
		base64Body(message.html),
		`--${boundary}--`,
		"",
	].join(CRLF);
}

/** Gmail wants unpadded base64url over the UTF-8 bytes of the raw message. */
export const encodeRawMessage = (raw: string): string => encodeBase64Url(raw);
