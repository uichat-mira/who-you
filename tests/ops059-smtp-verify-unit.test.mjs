import assert from "node:assert/strict";
import test from "node:test";
import { SmtpError, verifySmtpLogin } from "../dist/unit.mjs";

/**
 * Scripted SMTP server for the link-time credential check (OPS-059).
 * `failAt` decides which step reports a rejection.
 */
const smtpServer = ({
	starttls = true,
	authFail = false,
	greeting = "220 fake ESMTP ready",
} = {}) => {
	const queue = [greeting];
	const state = { commands: [], authAttempts: 0 };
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
			if (text.startsWith("EHLO")) {
				queue.push(
					...(starttls ? ["250-fake", "250 STARTTLS"] : ["250-fake", "250 SIZE 100000"]),
				);
			} else if (text.startsWith("STARTTLS")) {
				queue.push("220 2.0.0 Ready to start TLS");
			} else if (text.startsWith("AUTH PLAIN")) {
				state.authAttempts += 1;
				queue.push(authFail ? "535 5.7.8 rejected" : "235 2.7.0 accepted");
			} else if (text.startsWith("AUTH LOGIN")) {
				state.authAttempts += 1;
				queue.push(authFail ? "535 5.7.8 rejected" : "334 VXNlcm5hbWU6");
			} else if (text.startsWith("QUIT")) {
				queue.push("221 bye");
			}
		},
		async upgradeTls() {},
		async close() {},
	};
	return { connection, state };
};

test("verifySmtpLogin authenticates and quits without enqueuing a message", async () => {
	const server = smtpServer();
	await verifySmtpLogin(server.connection, {
		host: "smtp.189.cn",
		tls: "starttls",
		username: "13800138000",
		password: "app-password",
	});

	assert.ok(server.state.authAttempts >= 1, "AUTH must be attempted");
	const joined = server.state.commands.join("\n");
	// The whole point of OPS-059: prove the credential, send nothing.
	assert.equal(/MAIL FROM/i.test(joined), false, "must not issue MAIL FROM");
	assert.equal(/RCPT TO/i.test(joined), false, "must not issue RCPT TO");
	assert.equal(/^DATA\b/im.test(joined), false, "must not issue DATA");
	assert.ok(server.state.commands.some((line) => line.startsWith("QUIT")));
});

test("verifySmtpLogin surfaces a rejected password as provider_auth_failed", async () => {
	const server = smtpServer({ authFail: true });
	await assert.rejects(
		verifySmtpLogin(server.connection, {
			host: "smtp.example.com",
			tls: "starttls",
			username: "user@example.com",
			password: "wrong",
		}),
		(error) => error instanceof SmtpError && error.code === "provider_auth_failed",
	);
	assert.equal(/MAIL FROM/i.test(server.state.commands.join("\n")), false);
});

test("verifySmtpLogin refuses a server that does not offer STARTTLS", async () => {
	const server = smtpServer({ starttls: false });
	await assert.rejects(
		verifySmtpLogin(server.connection, {
			host: "smtp.example.com",
			tls: "starttls",
			username: "user@example.com",
			password: "app-password",
		}),
		(error) => error instanceof SmtpError && error.code === "provider_tls_required",
	);
	assert.equal(server.state.authAttempts, 0, "no credential before TLS");
});

test("verifySmtpLogin maps a non-220 greeting to provider_unreachable", async () => {
	const server = smtpServer({ greeting: "554 go away" });
	await assert.rejects(
		verifySmtpLogin(server.connection, {
			host: "smtp.example.com",
			tls: "implicit",
			username: "user@example.com",
			password: "app-password",
		}),
		(error) => error instanceof SmtpError && error.code === "provider_unreachable",
	);
});
