/**
 * Charset label aliases and bounded decoding for Chinese mail (OPS-061).
 *
 * WHATWG `TextDecoder` already understands `gb2312`, `gbk`, `gb18030`, `x-gbk`,
 * `GB_2312-80` and `csgb2312`. Windows and older Chinese clients additionally
 * emit labels it rejects (`cp936`, `ms936`, `euc-cn`, `gb2312-80`); those used to
 * throw, fall back to UTF-8 and turn a whole body, subject or filename into
 * U+FFFD.
 *
 * Only aliases inside the same byte space are added: GB2312 is a subset of GBK,
 * which is a subset of GB18030, so a GB-family label is decoded as `gbk`.
 */

const CHARSET_ALIASES: Record<string, string> = {
	cp936: "gbk",
	ms936: "gbk",
	"windows-936": "gbk",
	"euc-cn": "gbk",
	"x-euc-cn": "gbk",
	"gb2312-80": "gbk",
};

export const DEFAULT_CHARSET = "utf-8";

/** True when the string holds anything outside printable ASCII. */
export function hasNonAscii(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 0x20 || code > 0x7e) return true;
	}
	return false;
}

/** Maps a declared charset label to a WHATWG label; never returns empty. */
export function normalizeCharsetLabel(label: string | null | undefined): string {
	const trimmed = (label ?? "").trim().toLowerCase();
	if (!trimmed) return DEFAULT_CHARSET;
	return CHARSET_ALIASES[trimmed] ?? trimmed;
}

/** Decodes with a declared label, returning null instead of substituting. */
export function decodeStrict(bytes: Uint8Array, label: string): string | null {
	try {
		return new TextDecoder(normalizeCharsetLabel(label), { fatal: true, ignoreBOM: false })
			.decode(bytes);
	} catch {
		return null;
	}
}

/**
 * Best-effort decoding for bytes whose charset nobody declared (raw 8-bit
 * subjects, filenames and bodies from legacy clients).
 *
 * Order: strict UTF-8 first, since a valid UTF-8 sequence is unambiguous and is
 * never a coincidental GBK string; then GB18030, the PRC national standard and a
 * superset of GB2312/GBK; then windows-1252, which decodes any byte and so acts
 * as the last resort instead of U+FFFD.
 */
export function decodeUnlabelled(bytes: Uint8Array): string {
	const utf8 = decodeStrict(bytes, DEFAULT_CHARSET);
	if (utf8 !== null) return utf8;
	const gb = decodeStrict(bytes, "gb18030");
	if (gb !== null) return gb;
	return new TextDecoder("windows-1252").decode(bytes);
}

/**
 * Decodes a part body using the charset its sender declared.
 *
 * A declaration always wins: GBK byte pairs are also valid UTF-8 byte pairs for
 * unrelated code points, so preferring UTF-8 would silently garble a correctly
 * labelled GBK body into plausible-looking but wrong Chinese text.
 *
 * When the declared label is unknown or its bytes do not conform, we fall back to
 * strict UTF-8 and then windows-1252, so one bad byte cannot discard a message.
 * Only a body with no declaration at all uses the CJK-aware best-effort order.
 */
export function decodeBytes(
	bytes: Uint8Array,
	label: string | null | undefined,
): string {
	const declared = (label ?? "").trim();
	if (!declared) return decodeUnlabelled(bytes);
	const decoded = decodeStrict(bytes, declared);
	if (decoded !== null) return decoded;
	const utf8 = decodeStrict(bytes, DEFAULT_CHARSET);
	if (utf8 !== null) return utf8;
	return new TextDecoder("windows-1252").decode(bytes);
}
