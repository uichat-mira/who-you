#!/usr/bin/env node
/**
 * Read-only compatibility probe for user-supplied IMAP/SMTP providers (OPS-056).
 *
 * Purpose is evidence, not features. It answers the questions that decide
 * whether a provider can be linked at all, before any product code changes:
 *
 *   1. Are IMAP 993 and the SMTP submission ports reachable from this egress?
 *   2. Does the IMAP server advertise the RFC 2971 ID extension? NetEase
 *      (163/126) answers SELECT with "Unsafe Login" until the client sends it.
 *   3. Which login identifier does the server accept, the full address or the
 *      local part only? China Telecom 189 documents the local part.
 *   4. Which SMTP AUTH mechanisms are offered, and does AUTH actually succeed?
 *
 * It never sends a message, never mutates the mailbox and never writes
 * credentials to disk. Credentials come from the environment only, and nothing
 * that identifies the account is echoed into the report.
 *
 * Usage:
 *   node scripts/probe-imap-smtp.mjs --phase preflight
 *   node scripts/probe-imap-smtp.mjs --phase preflight --provider 163 --provider 189
 *   node scripts/probe-imap-smtp.mjs --phase preflight --imap mail.example.com:993 --smtp mail.example.com:465
 *   PROBE_ADDRESS=user@189.cn PROBE_SECRET=**** node scripts/probe-imap-smtp.mjs --phase auth --provider 189
 *   node scripts/probe-imap-smtp.mjs --phase preflight --out result.json
 *
 * Phases:
 *   preflight  TLS/plaintext connect, greeting, CAPABILITY / EHLO only.
 *   auth       Adds LOGIN, SELECT with and without ID, SMTP AUTH. Still sends
 *              no message, issues no STORE/EXPUNGE and fetches no body.
 *
 * Exit codes: 0 when every requested provider probed without a blocking
 * problem, 1 when any reported one, 2 on usage error.
 */

import tls from "node:tls";
import { connect as netConnect } from "node:net";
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
} from "./probe-imap-smtp-lib.mjs";

const CONNECT_TIMEOUT_MS = 12_000;
const COMMAND_TIMEOUT_MS = 15_000;
const CONNECT_ATTEMPTS = 3;
const MAX_REPLY_LINES = 200;
const PROBE_NAME = "who-you-probe";

const option = (name) => {
	const index = process.argv.indexOf(name);
	return index === -1 ? undefined : process.argv[index + 1];
};

const allOptions = (name) => {
	const values = [];
	for (let index = 0; index < process.argv.length; index += 1) {
		if (process.argv[index] === name && process.argv[index + 1]) values.push(process.argv[index + 1]);
	}
	return values;
};

const phase = (option("--phase") ?? "preflight").trim().toLowerCase();
if (phase !== "preflight" && phase !== "auth") {
	console.error("usage: node scripts/probe-imap-smtp.mjs --phase preflight|auth [--provider <name>]...");
	process.exit(2);
}

const requested = allOptions("--provider");
const customImap = option("--imap");
const customSmtp = option("--smtp");
const customLabel = (option("--label") ?? "custom").trim();

if (customImap || customSmtp) {
	if (requested.length) {
		console.error("--imap / --smtp cannot be combined with --provider");
		process.exit(2);
	}
	const imap = parseCustomTarget("imap", customImap);
	const smtp = parseCustomTarget("smtp", customSmtp);
	if (!imap || !smtp) {
		console.error("--imap host:port must be 993 or 143; --smtp host:port must be 465 or 587");
		process.exit(2);
	}
	PRESETS[customLabel] = { imap, smtp: [smtp] };
}

const names = requested.length
	? requested.map((value) => value.trim().toLowerCase())
	: customImap || customSmtp
		? [customLabel]
		: Object.keys(PRESETS);
const unknown = names.filter((name) => !PRESETS[name]);
if (unknown.length) {
	console.error(`unknown provider preset: ${unknown.join(", ")} (known: ${Object.keys(PRESETS).join(", ")})`);
	process.exit(2);
}

const outFile = option("--out");
const address = (process.env.PROBE_ADDRESS ?? "").trim();
const secret = process.env.PROBE_SECRET ?? "";
if (phase === "auth" && (!address || !secret)) {
	console.error("auth phase requires PROBE_ADDRESS and PROBE_SECRET in the environment");
	process.exit(2);
}

const delay = (ms) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));

const withTimeout = (promise, label, ms = COMMAND_TIMEOUT_MS) =>
	new Promise((resolve, reject) => {
		const timer = globalThis.setTimeout(() => reject(new Error(`${label}_timeout`)), ms);
		promise.then(
			(value) => {
				globalThis.clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				globalThis.clearTimeout(timer);
				reject(error);
			},
		);
	});

const openImplicitTls = (host, port) =>
	new Promise((resolve, reject) => {
		const socket = tls.connect(
			{ host, port, servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2" },
			() => resolve(socket),
		);
		socket.once("error", reject);
		socket.once("timeout", () => reject(new Error("connect_timeout")));
		socket.setTimeout(CONNECT_TIMEOUT_MS);
	});

const openPlain = (host, port) =>
	new Promise((resolve, reject) => {
		const socket = netConnect({ host, port }, () => resolve(socket));
		socket.once("error", reject);
		socket.once("timeout", () => reject(new Error("connect_timeout")));
		socket.setTimeout(CONNECT_TIMEOUT_MS);
	});

/** Retries transient connect failures; a first attempt often loses a race. */
const connectWithRetry = async (label, opener) => {
	let lastError = null;
	for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt += 1) {
		try {
			return await opener();
		} catch (error) {
			lastError = error;
			if (attempt < CONNECT_ATTEMPTS) await delay(1000 * attempt);
		}
	}
	throw new Error(`${label}:${lastError?.code ?? lastError?.message ?? "error"}`);
};

/** Line reader over a socket, 1:1 byte mapping so literals can be counted. */
const createReader = (socket) => {
	socket.setEncoding("latin1");
	let buffer = "";
	let ended = false;
	const iterator = socket[Symbol.asyncIterator]();
	const pump = async (label) => {
		const next = await withTimeout(iterator.next(), label, COMMAND_TIMEOUT_MS);
		if (next.done) {
			ended = true;
			return false;
		}
		buffer += next.value;
		return true;
	};
	return async (label) => {
		for (;;) {
			const index = buffer.indexOf("\r\n");
			if (index !== -1) {
				const line = buffer.slice(0, index);
				buffer = buffer.slice(index + 2);
				return line;
			}
			if (ended) return null;
			if (!(await pump(label))) return null;
		}
	};
};

const closeSocket = (socket) =>
	new Promise((resolve) => {
		if (!socket || socket.destroyed) {
			resolve();
			return;
		}
		socket.once("close", () => resolve());
		socket.end();
		globalThis.setTimeout(() => {
			socket.destroy();
			resolve();
		}, 2000);
	});

const tlsInfo = (socket) => ({
	authorized: socket.authorized === true,
	protocol: typeof socket.getProtocol === "function" ? (socket.getProtocol() ?? null) : null,
});

const trim = (value, max = 160) => (typeof value === "string" ? value.slice(0, max) : null);

const sendCommand = async (socket, readLine, tag, command) => {
	socket.write(`${tag} ${command}\r\n`);
	return readTagged(readLine, tag);
};

/** Reads a multi-line SMTP reply and returns the final status code. */
const readSmtpReply = async (readLine, label) => {
	const lines = [];
	for (let index = 0; index < MAX_REPLY_LINES; index += 1) {
		const line = await readLine(label);
		if (line === null) break;
		lines.push(line);
		if (line.length >= 4 && line[3] !== "-") break;
	}
	const code = lines.length ? Number.parseInt(lines[lines.length - 1].slice(0, 3), 10) : 0;
	return { code: Number.isInteger(code) ? code : 0, lines };
};

const probeImap = async (host, port) => {
	const report = {
		endpoint: `${host}:${port}`,
		reachable: false,
		tls: null,
		greeting: null,
		capabilities: [],
		idExtension: false,
		starttlsAdvertised: false,
		authMechanisms: [],
		problems: [],
	};
	let socket = null;
	try {
		socket = await connectWithRetry("imap_connect", () => openImplicitTls(host, port));
		report.reachable = true;
		report.tls = tlsInfo(socket);
		const readLine = createReader(socket);

		const greeting = await readLine("greeting");
		report.greeting = trim(greeting);
		if (!greeting || !/^\* (OK|PREAUTH)/i.test(greeting)) {
			report.problems.push("greeting_not_ok");
			return report;
		}

		const capability = await sendCommand(socket, readLine, "a1", "CAPABILITY");
		report.capabilities = capabilityTokens(capability.lines);
		report.idExtension = report.capabilities.includes("ID");
		report.starttlsAdvertised = report.capabilities.includes("STARTTLS");
		report.authMechanisms = authMechanismsFrom(report.capabilities, greeting);
		if (capability.status !== "OK") report.problems.push("capability_failed");
		if (!report.idExtension) report.problems.push("id_not_advertised");

		if (phase !== "auth") {
			await sendCommand(socket, readLine, "a2", "LOGOUT").catch(() => undefined);
			return report;
		}

		const user = quoteImapArg(address);
		const pass = quoteImapArg(secret);
		if (user === null || pass === null) {
			report.problems.push("credential_unquotable");
			return report;
		}
		const login = await sendCommand(socket, readLine, "a2", `LOGIN ${user} ${pass}`);
		report.login = { status: login.status, failureClass: classifyImapFailure(login.tagged) };
		if (login.status !== "OK") {
			report.problems.push("login_rejected");
			await sendCommand(socket, readLine, "a9", "LOGOUT").catch(() => undefined);
			return report;
		}

		const beforeId = await sendCommand(socket, readLine, "a3", 'SELECT "INBOX"');
		report.selectBeforeId = {
			status: beforeId.status,
			failureClass: classifyImapFailure(beforeId.tagged),
			sample: trim(beforeId.tagged),
		};

		if (beforeId.status === "OK") {
			report.selectAfterId = { status: "not_needed" };
		} else if (report.idExtension) {
			const idResponse = await sendCommand(
				socket,
				readLine,
				"a4",
				`ID ("name" "${PROBE_NAME}" "version" "0.0.0" "vendor" "uichat-mira")`,
			);
			report.idResponse = {
				status: idResponse.status,
				failureClass: classifyImapFailure(idResponse.tagged),
			};
			const afterId = await sendCommand(socket, readLine, "a5", 'SELECT "INBOX"');
			report.selectAfterId = {
				status: afterId.status,
				failureClass: classifyImapFailure(afterId.tagged),
			};
			if (afterId.status === "OK") {
				report.uidValidityPresent = afterId.lines.some((line) => /UIDVALIDITY/i.test(line));
				report.uidNextPresent = afterId.lines.some((line) => /UIDNEXT/i.test(line));
			}
		}

		await sendCommand(socket, readLine, "a6", "LOGOUT").catch(() => undefined);
		return report;
	} catch (error) {
		report.problems.push(`connect_failed:${error?.message ?? "error"}`);
		return report;
	} finally {
		await closeSocket(socket);
	}
};

/** Runs one SMTP AUTH with PLAIN, falling back to LOGIN. Never sends DATA. */
const authenticate = async (readLine, socket, report) => {
	const mechanisms = report.authMechanisms;
	if (mechanisms.includes("PLAIN")) {
		socket.write(`AUTH PLAIN ${toBase64(`\u0000${address}\u0000${secret}`)}\r\n`);
		const reply = await readSmtpReply(readLine, "auth");
		report.auth = { mechanism: "PLAIN", code: reply.code, ok: reply.code === 235 };
		if (reply.code !== 235) report.problems.push("auth_rejected");
		return;
	}
	if (mechanisms.includes("LOGIN")) {
		socket.write("AUTH LOGIN\r\n");
		const userPrompt = await readSmtpReply(readLine, "auth_login_user");
		if (userPrompt.code !== 334) {
			report.auth = { mechanism: "LOGIN", code: userPrompt.code, ok: false };
			report.problems.push("auth_rejected");
			return;
		}
		socket.write(`${toBase64(address)}\r\n`);
		const passPrompt = await readSmtpReply(readLine, "auth_login_pass");
		if (passPrompt.code !== 334) {
			report.auth = { mechanism: "LOGIN", code: passPrompt.code, ok: false };
			report.problems.push("auth_rejected");
			return;
		}
		socket.write(`${toBase64(secret)}\r\n`);
		const final = await readSmtpReply(readLine, "auth_login_final");
		report.auth = { mechanism: "LOGIN", code: final.code, ok: final.code === 235 };
		if (final.code !== 235) report.problems.push("auth_rejected");
		return;
	}
	report.auth = { mechanism: null, code: null, ok: false, reason: "no_supported_mechanism" };
	report.problems.push("auth_mechanism_unsupported");
};

const probeSmtpPort = async (host, port, mode) => {
	const report = {
		endpoint: `${host}:${port}`,
		mode,
		reachable: false,
		tls: null,
		greeting: null,
		capabilities: [],
		authMechanisms: [],
		problems: [],
	};
	let socket = null;
	try {
		socket =
			mode === "implicit"
				? await connectWithRetry("smtp_connect", () => openImplicitTls(host, port))
				: await connectWithRetry("smtp_connect", () => openPlain(host, port));
		report.reachable = true;
		if (mode === "implicit") report.tls = tlsInfo(socket);
		const readLine = createReader(socket);

		const greeting = await readSmtpReply(readLine, "greeting");
		report.greeting = trim(greeting.lines[greeting.lines.length - 1]);
		if (greeting.code !== 220) {
			report.problems.push("greeting_not_220");
			return report;
		}

		socket.write("EHLO who-you.invalid\r\n");
		const ehlo = await readSmtpReply(readLine, "ehlo");
		report.capabilities = ehlo.lines
			.slice(1)
			.map((line) => line.slice(4).trim().toUpperCase())
			.filter(Boolean);
		const authLine = (list) => (list.find((line) => line.startsWith("AUTH")) ?? "");
		const mechanismsOf = (line) => line.replace(/^AUTH\s*=?\s*/i, "").split(/\s+/).filter(Boolean);
		report.authMechanisms = mechanismsOf(authLine(report.capabilities));

		if (mode === "starttls") {
			if (!report.capabilities.includes("STARTTLS")) {
				report.problems.push("starttls_not_advertised");
				socket.write("QUIT\r\n");
				return report;
			}
			socket.write("STARTTLS\r\n");
			const started = await readSmtpReply(readLine, "starttls");
			if (started.code !== 220) {
				report.problems.push("starttls_rejected");
				socket.write("QUIT\r\n");
				return report;
			}
			const upgraded = tls.connect(
				{ socket, servername: host, rejectUnauthorized: true, minVersion: "TLSv1.2" },
				() => undefined,
			);
			await withTimeout(
				new Promise((resolve, reject) => {
					upgraded.once("secureConnect", resolve);
					upgraded.once("error", reject);
				}),
				"starttls_handshake",
				CONNECT_TIMEOUT_MS,
			);
			report.tls = tlsInfo(upgraded);
			socket = upgraded;
			const secureReader = createReader(socket);
			socket.write("EHLO who-you.invalid\r\n");
			const secureEhlo = await readSmtpReply(secureReader, "ehlo_secure");
			report.postTlsCapabilities = secureEhlo.lines
				.slice(1)
				.map((line) => line.slice(4).trim().toUpperCase())
				.filter(Boolean);
			const secureMechanisms = mechanismsOf(authLine(report.postTlsCapabilities));
			if (secureMechanisms.length) report.authMechanisms = secureMechanisms;
			if (phase === "auth") await authenticate(secureReader, socket, report);
			socket.write("QUIT\r\n");
			return report;
		}

		if (!report.authMechanisms.length) report.problems.push("auth_not_advertised");
		if (phase === "auth") await authenticate(readLine, socket, report);
		socket.write("QUIT\r\n");
		return report;
	} catch (error) {
		report.problems.push(`connect_failed:${error?.message ?? "error"}`);
		return report;
	} finally {
		await closeSocket(socket);
	}
};

const probeSmtp = async (ports) => {
	const attempts = [];
	for (const [host, port, mode] of ports) {
		attempts.push(await probeSmtpPort(host, port, mode));
	}
	const working = attempts.find((entry) => entry.reachable && entry.problems.length === 0);
	return {
		// The first working endpoint is what product code should prefer; every
		// attempt is kept so a blocked port is visible evidence, not silence.
		preferred: working ? working.endpoint : null,
		attempts,
	};
};

const run = async () => {
	const report = {
		generatedAt: new Date().toISOString(),
		phase,
		probe: PROBE_NAME,
		// A local run proves the server side only; the Worker egress is what
		// decides feasibility in production.
		egress: { runtime: `node/${process.version}`, platform: process.platform },
		identity: phase === "auth" ? { addressShape: addressShape(address), secretLength: secret.length } : null,
		providers: {},
	};

	for (const name of names) {
		const preset = PRESETS[name];
		report.providers[name] = {
			imap: await probeImap(preset.imap[0], preset.imap[1]),
			smtp: await probeSmtp(preset.smtp),
		};
	}

	const body = JSON.stringify(report, null, 2);
	if (outFile) {
		const { writeFile } = await import("node:fs/promises");
		await writeFile(outFile, `${body}\n`, "utf8");
		console.log(`wrote ${outFile}`);
	} else {
		console.log(body);
	}

	const blocking = Object.values(report.providers).some((entry) => isPreflightBlocked(entry));
	process.exit(blocking ? 1 : 0);
};

await run();
