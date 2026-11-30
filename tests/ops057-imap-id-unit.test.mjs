import assert from "node:assert/strict";
import test from "node:test";
import { ImapError, openImapSession } from "../dist/unit.mjs";

/**
 * Scripted IMAP server for the RFC 2971 ID slice (OPS-057).
 *
 * Only the commands the session emits are answered, so any unexpected command
 * shows up as a stalled read instead of being silently tolerated.
 */
const imapServer = ({
	capabilities = "IMAP4rev1 ID",
	idReply = "OK",
	selectReply = "OK",
	greeting = "* OK fake IMAP ready",
} = {}) => {
	const queue = [greeting];
	const state = { commands: [] };
	const connection = {
		async readLine() {
			const line = queue.shift();
			if (line === undefined) throw new Error("unexpected read");
			return line;
		},
		async readBytes() {
			throw new Error("no literals expected");
		},
		async write(data) {
			const text = String(data);
			state.commands.push(text.trimEnd());
			const space = text.indexOf(" ");
			const tag = text.slice(0, space);
			const command = text.slice(space + 1).trimEnd();
			if (command.startsWith("CAPABILITY")) {
				queue.push(`* CAPABILITY ${capabilities}`, `${tag} OK CAPABILITY completed`);
			} else if (command.startsWith("LOGIN")) {
				queue.push(`${tag} OK LOGIN completed`);
			} else if (command.startsWith("ID")) {
				queue.push(`${tag} ${idReply === "OK" ? "OK ID completed" : `${idReply} ID rejected`}`);
			} else if (command.startsWith("SELECT")) {
				if (selectReply !== "OK") {
					queue.push(`${tag} NO Unsafe Login. Please contact kefu@188.com for help`);
					return;
				}
				queue.push(
					"* FLAGS (\\Seen)",
					"* OK [UIDVALIDITY 42] UIDs valid",
					"* OK [UIDNEXT 7] Predicted next UID",
					`${tag} OK [READ-WRITE] SELECT completed`,
				);
			} else if (command.startsWith("LOGOUT")) {
				queue.push("* BYE", `${tag} OK LOGOUT completed`);
			}
		},
		async upgradeTls() {},
		async close() {},
	};
	return { connection, state };
};

const session = (server) =>
	openImapSession(server.connection, {
		host: "imap.example.com",
		tls: "implicit",
		username: "linked@example.net",
		password: "app-password",
	});

test("IMAP sends RFC 2971 ID before SELECT when the server advertises it", async () => {
	const server = imapServer();
	const opened = await session(server);
	const idLine = server.state.commands.find((line) => /\bID \(/.test(line));
	assert.ok(idLine, "an ID command must be sent");
	assert.ok(idLine.includes('"name" "who-you"'));
	assert.ok(idLine.includes('"vendor" "uichat-mira"'));

	await opened.selectInbox();
	const idIndex = server.state.commands.findIndex((line) => /\bID \(/.test(line));
	const selectIndex = server.state.commands.findIndex((line) => line.includes("SELECT"));
	// NetEase refuses SELECT until the client identifies itself, so ordering is
	// part of the contract, not an implementation detail.
	assert.ok(idIndex !== -1 && selectIndex !== -1);
	assert.ok(idIndex < selectIndex, "ID must precede SELECT");
});

test("IMAP skips ID when the server does not advertise the capability", async () => {
	const server = imapServer({ capabilities: "IMAP4rev1" });
	const opened = await session(server);
	assert.equal(
		server.state.commands.some((line) => /\bID \(/.test(line)),
		false,
	);
	// The session must still be usable on servers without ID (e.g. Gmail).
	assert.deepEqual(await opened.selectInbox(), { uidValidity: 42, uidNext: 7 });
});

test("a rejected ID does not fail the session", async () => {
	const server = imapServer({ idReply: "BAD" });
	const opened = await session(server);
	assert.ok(server.state.commands.some((line) => /\bID \(/.test(line)));
	assert.deepEqual(await opened.selectInbox(), { uidValidity: 42, uidNext: 7 });
});

test("login failure still surfaces as provider_auth_failed before ID", async () => {
	const server = imapServer();
	let failed = false;
	// Replace the LOGIN branch with a rejection to prove the error path is
	// untouched by the new ID step.
	const originalWrite = server.connection.write;
	server.connection.write = async (data) => {
		if (String(data).includes("LOGIN")) {
			failed = true;
			throw new ImapError("provider_auth_failed");
		}
		return originalWrite(data);
	};
	await assert.rejects(session(server), (error) => error instanceof ImapError);
	assert.equal(failed, true);
	assert.equal(
		server.state.commands.some((line) => /\bID \(/.test(line)),
		false,
	);
});

test("a greeting [CAPABILITY ...] avoids the extra CAPABILITY round trip", async () => {
	// QQ and Gmail volunteer capabilities in the greeting; NetEase does not.
	const server = imapServer({ greeting: "* OK [CAPABILITY IMAP4rev1 ID] ready" });
	const opened = await session(server);
	assert.equal(
		server.state.commands.some((line) => line.includes("CAPABILITY")),
		false,
		"no CAPABILITY command should be sent when the greeting already listed them",
	);
	assert.ok(server.state.commands.some((line) => /\bID \(/.test(line)));
	assert.deepEqual(await opened.selectInbox(), { uidValidity: 42, uidNext: 7 });
});

test("a greeting without capabilities still issues exactly one CAPABILITY", async () => {
	// NetEase answers a bare "* OK Coremail System IMap Server Ready".
	const server = imapServer({ greeting: "* OK Coremail System IMap Server Ready" });
	const opened = await session(server);
	assert.equal(
		server.state.commands.filter((line) => line.includes("CAPABILITY")).length,
		1,
	);
	assert.ok(server.state.commands.some((line) => /\bID \(/.test(line)));
	assert.deepEqual(await opened.selectInbox(), { uidValidity: 42, uidNext: 7 });
});
