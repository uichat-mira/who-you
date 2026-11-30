/**
 * Decides whether a login identifier may send as a given address (OPS-058).
 *
 * Providers disagree on what the SMTP/IMAP login looks like: 163, 126, QQ and
 * 139 authenticate with the full address, while 189 documents the local part
 * only ("仅输入 @ 前面的部分"). Both shapes identify the same mailbox, so both
 * are accepted. A different account is still refused:
 *
 *   - a username that carries a domain must equal the address exactly;
 *   - a username without a domain must equal the address's local part.
 *
 * This is a pre-flight guard, not the anti-relay control. `MAIL FROM` always
 * uses the identity address, and the provider rejects an envelope that does not
 * belong to the authenticated account, so relaxing the identifier shape cannot
 * turn the Worker into an open relay.
 */

/** C0 controls and DEL would reach an IMAP/SMTP command line. */
const hasControlCharacter = (value: string): boolean => {
	for (const char of value) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
};

const normalize = (value: string): string | null => {
	const trimmed = value.trim().toLowerCase();
	if (!trimmed) return null;
	if (hasControlCharacter(trimmed)) return null;
	if (/\s/.test(trimmed)) return null;
	return trimmed;
};

/** Exactly one `@`, with non-empty local part and domain. */
const isAddressShaped = (value: string): boolean => {
	const at = value.indexOf("@");
	if (at <= 0) return false;
	if (at !== value.lastIndexOf("@")) return false;
	return at < value.length - 1;
};

export function identityMatchesAddress(address: string, username: string): boolean {
	const candidate = normalize(address);
	const login = normalize(username);
	if (!candidate || !login) return false;
	if (!isAddressShaped(candidate)) return false;
	if (login === candidate) return true;
	// A login carrying its own domain must be the same address, otherwise it
	// would authenticate one mailbox and claim another.
	if (login.includes("@")) return false;
	return login === candidate.slice(0, candidate.lastIndexOf("@"));
}
