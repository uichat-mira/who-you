/**
 * Pure helpers for the IMAP/SMTP compatibility probe (OPS-056).
 *
 * Everything here is deterministic and network-free so the parsers that decide
 * "does this server advertise ID" can be unit tested. The CLI keeps the socket
 * work.
 */

/**
 * Public provider endpoints. These are documented server names, not user data,
 * so they are safe to keep in the repository and in probe output.
 *
 * SMTP lists several submission endpoints per provider: NetEase and 139 were
 * observed to accept implicit TLS on 465 while their 587 STARTTLS listener did
 * not answer, so every candidate is recorded instead of guessed.
 *
 * These are convenience presets only. `--imap` / `--smtp` let any other
 * standards-compliant server be probed without adding a preset, which is the
 * point of supporting generic IMAP/SMTP identities.
 */
export const PRESETS = {
	"163": {
		imap: ["imap.163.com", 993],
		smtp: [
			["smtp.163.com", 465, "implicit"],
			["smtp.163.com", 587, "starttls"],
		],
	},
	"126": {
		imap: ["imap.126.com", 993],
		smtp: [
			["smtp.126.com", 465, "implicit"],
			["smtp.126.com", 587, "starttls"],
		],
	},
	qq: {
		imap: ["imap.qq.com", 993],
		smtp: [
			["smtp.qq.com", 465, "implicit"],
			["smtp.qq.com", 587, "starttls"],
		],
	},
	"139": {
		imap: ["imap.139.com", 993],
		smtp: [
			["smtp.139.com", 465, "implicit"],
			["smtp.139.com", 587, "starttls"],
		],
	},
	"189": {
		imap: ["imap.189.cn", 993],
		smtp: [
			["smtp.189.cn", 465, "implicit"],
			["smtp.189.cn", 587, "starttls"],
		],
	},
};

/**
 * Parses `host:port` into a probe target. Port 465 is implicit TLS, 587 and 143
 * use STARTTLS, everything else is rejected because the product allowlist does
 * not accept it either.
 */
export const parseCustomTarget = (protocol, value) => {
	const trimmed = (value ?? "").trim();
	const index = trimmed.lastIndexOf(":");
	if (index <= 0) return null;
	const host = trimmed.slice(0, index).trim().toLowerCase();
	const port = Number.parseInt(trimmed.slice(index + 1), 10);
	if (!host || !Number.isInteger(port)) return null;
	if (protocol === "imap") {
		if (port === 993) return [host, port, "implicit"];
		if (port === 143) return [host, port, "starttls"];
		return null;
	}
	if (port === 465) return [host, port, "implicit"];
	if (port === 587) return [host, port, "starttls"];
	return null;
};

/** IMAP arguments are quoted; CR/LF would allow command injection. */
export const quoteImapArg = (value) => {
	if (value.includes("\r") || value.includes("\n")) return null;
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
};

/** Base64 over the UTF-8 bytes, used for both SASL and SMTP AUTH LOGIN. */
export const toBase64 = (value) => {
	const bytes = new TextEncoder().encode(value);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
};

/** Collects the tokens of every `* CAPABILITY` untagged line. */
export const capabilityTokens = (lines) =>
	lines
		.filter((line) => line.toUpperCase().startsWith("* CAPABILITY"))
		.flatMap((line) => line.slice("* CAPABILITY".length).trim().split(/\s+/))
		.filter(Boolean)
		.map((token) => token.toUpperCase());

/**
 * Extracts `AUTH=` mechanisms from capabilities, falling back to the greeting
 * because some servers (126/163) advertise XOAUTH2 only in the greeting.
 */
export const authMechanismsFrom = (capabilities, ...greetings) => {
	const declared = capabilities
		.filter((token) => token.startsWith("AUTH="))
		.map((token) => token.slice("AUTH=".length));
	if (declared.length) return declared;
	for (const greeting of greetings) {
		const match = /AUTH=([A-Z0-9-]+)/i.exec(greeting ?? "");
		if (match) return [match[1].toUpperCase()];
	}
	return [];
};

/** Maps a tagged failure line to a fixed class; never returns server prose. */
export const classifyImapFailure = (tagged) => {
	if (!tagged) return null;
	const upper = tagged.toUpperCase();
	if (upper.includes("UNSAFE LOGIN")) return "unsafe_login";
	if (upper.includes("AUTHENTICATIONFAILED") || upper.includes("AUTHENTICATION FAILED")) return "auth_failed";
	if (upper.includes("LOGIN FAILED")) return "login_failed";
	if (upper.includes("UNAVAILABLE")) return "unavailable";
	return "other";
};

/**
 * Collects untagged lines until the tagged completion line. Only the commands
 * this probe issues (CAPABILITY, LOGIN, ID, SELECT, LOGOUT) are used, none of
 * which return literals, so no literal draining is required.
 */
export const readTagged = async (readLine, tag) => {
	const lines = [];
	for (let index = 0; index < 200; index += 1) {
		const line = await readLine(`${tag}_read`);
		if (line === null) return { lines, status: "disconnected" };
		if (line.startsWith(`${tag} `)) {
			const rest = line.slice(tag.length + 1).trim().toUpperCase();
			if (rest.startsWith("OK")) return { lines, status: "OK", tagged: line };
			if (rest.startsWith("NO")) return { lines, status: "NO", tagged: line };
			return { lines, status: "BAD", tagged: line };
		}
		lines.push(line);
	}
	return { lines, status: "line_limit" };
};

/** Classifies a login identifier so no address reaches the report. */
export const addressShape = (value) => {
	if (!value) return "absent";
	return value.includes("@") ? "full_address" : "local_part";
};

/** A provider passes preflight when IMAP answered and some SMTP port worked. */
export const isPreflightBlocked = (entry) => {
	const smtpOk = entry.smtp.attempts.some(
		(attempt) => attempt.reachable && attempt.problems.length === 0,
	);
	return entry.imap.problems.length > 0 || !smtpOk;
};
