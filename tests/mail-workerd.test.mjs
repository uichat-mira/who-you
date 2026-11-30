import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { connect, seedMailbox, seedTwoAccounts, withWorker } from "./workerd-harness.mjs";

const simpleRaw = (messageId, subject, body) =>
	[
		"From: Alice <alice@example.com>",
		"To: alpha@tomlab.cn",
		`Subject: ${subject}`,
		`Message-ID: <${messageId}>`,
		"Date: Tue, 3 Nov 2026 10:00:00 +0000",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		body,
	].join("\r\n");

const dmarcFailRaw = (messageId) =>
	[
		"Authentication-Results: mx.cloudflare.net; spf=fail; dkim=fail; dmarc=fail",
		"From: Spoof <spoof@example.com>",
		"To: alpha@tomlab.cn",
		"Subject: Suspicious",
		`Message-ID: <${messageId}>`,
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"quarantined body",
	].join("\r\n");

const attachmentRaw = [
	"From: Carol <carol@example.com>",
	"To: alpha@tomlab.cn",
	"Subject: File",
	"Message-ID: <att-1@example.com>",
	"MIME-Version: 1.0",
	'Content-Type: multipart/mixed; boundary="b1"',
	"",
	"--b1",
	"Content-Type: text/plain; charset=utf-8",
	"",
	"see attached",
	"--b1",
	'Content-Type: application/pdf; name="report.pdf"',
	'Content-Disposition: attachment; filename="../../report.pdf"',
	"Content-Transfer-Encoding: base64",
	"",
	"JVBERi0xLjQ=",
	"--b1--",
	"",
].join("\r\n");

async function postInbound(mf, payload) {
	const response = await mf.dispatchFetch("https://127.0.0.1/__inbound", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
	assert.equal(response.status, 200);
	return response.json();
}

test("inbound mail is stored once and readable through scoped MCP tools with untrusted markers", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		const inbound = await postInbound(mf, {
			to: "alpha@tomlab.cn",
			from: "alice@example.com",
			raw: simpleRaw("in-1@example.com", "Quarterly numbers", "Hello from the outside."),
		});
		assert.equal(inbound.rejected, null);

		const client = await connect(mf, "fixture-consumer-1");
		try {
			const mailbox = await client.callTool({ name: "whoyou_mailbox_get", arguments: {} });
			assert.equal(mailbox.structuredContent.address, "alpha@tomlab.cn");
			assert.equal(mailbox.structuredContent.messageCount, 1);
			assert.equal(mailbox.structuredContent.quarantineCount, 0);

			const found = await client.callTool({
				name: "whoyou_mail_search",
				arguments: { query: "quarterly" },
			});
			assert.equal(found.structuredContent.nextCursor, null);
			assert.equal(found.structuredContent.messages.length, 1);
			assert.equal(found.structuredContent.messages[0].subject, "Quarterly numbers");
			assert.match(found.content[0].text, /UNTRUSTED_EMAIL_CONTENT/);

			const messageId = found.structuredContent.messages[0].id;
			const threadId = found.structuredContent.messages[0].threadId;
			const thread = await client.callTool({
				name: "whoyou_mail_thread_get",
				arguments: { threadId },
			});
			assert.equal(thread.structuredContent.messages.length, 1);

			const message = await client.callTool({
				name: "whoyou_mail_message_get",
				arguments: { messageId, include: "text" },
			});
			assert.equal(message.isError, undefined);
			assert.equal(message.structuredContent.untrusted, true);
			assert.match(message.structuredContent.body, /Hello from the outside\./);
			assert.equal(message.structuredContent.truncated, false);
			assert.match(message.content[0].text, /UNTRUSTED_EMAIL_CONTENT/);

			const missingBody = await client.callTool({
				name: "whoyou_mail_message_get",
				arguments: { messageId, include: "html" },
			});
			assert.equal(missingBody.isError, true);
			assert.equal(missingBody.structuredContent.error, "message_body_unavailable");
		} finally {
			await client.close();
		}

		const rows = await db
			.prepare("SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = 'mbx_a'")
			.first();
		assert.equal(rows.total, 1);
		const bucket = await mf.getR2Bucket("MAIL_BUCKET");
		const stored = await bucket.list({ prefix: "accounts/account-a/mailboxes/mbx_a/" });
		assert.equal(stored.objects.length, 2); // raw.eml + body.txt
	});
});

test("unknown, disabled and foreign-domain recipients are rejected and never stored", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		await seedMailbox(db, {
			id: "mbx_c",
			accountId: "account-c",
			address: "gamma@tomlab.cn",
			localPart: "gamma",
			status: "disabled",
		});

		const unknown = await postInbound(mf, {
			to: "nobody@tomlab.cn",
			raw: simpleRaw("unknown@example.com", "x", "y"),
		});
		assert.match(unknown.rejected, /^550 5\.1\.1/);

		const disabled = await postInbound(mf, {
			to: "gamma@tomlab.cn",
			raw: simpleRaw("disabled@example.com", "x", "y"),
		});
		assert.match(disabled.rejected, /^550 5\.1\.1/);

		const foreign = await postInbound(mf, {
			to: "alpha@other.cn",
			raw: simpleRaw("foreign@example.com", "x", "y"),
		});
		assert.match(foreign.rejected, /^550 5\.1\.1/);

		const rows = await db.prepare("SELECT COUNT(*) AS total FROM messages").first();
		assert.equal(rows.total, 0);
	});
});

test("duplicate Message-ID delivery is idempotent and retains a single object set", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		const raw = simpleRaw("dup@example.com", "Duplicate", "same bytes");
		const first = await postInbound(mf, { to: "alpha@tomlab.cn", raw });
		const second = await postInbound(mf, { to: "alpha@tomlab.cn", raw });
		assert.equal(first.rejected, null);
		assert.equal(second.rejected, null);
		const rows = await db.prepare("SELECT COUNT(*) AS total FROM messages").first();
		assert.equal(rows.total, 1);
		const bucket = await mf.getR2Bucket("MAIL_BUCKET");
		const objects = await bucket.list();
		assert.equal(objects.objects.length, 2);
	});
});

test("concurrent duplicate deliveries preserve the winning R2 objects and quota counters", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		const raw = simpleRaw("racy@example.com", "Race", "one accepted body");
		const outcomes = await Promise.all(Array.from({ length: 4 }, () =>
			postInbound(mf, { to: "alpha@tomlab.cn", raw }),
		));
		assert.ok(outcomes.every(x => x.rejected === null));
		const message = await db.prepare("SELECT raw_key, text_key FROM messages WHERE mailbox_id = 'mbx_a'").first();
		assert.ok(message);
		const bucket = await mf.getR2Bucket("MAIL_BUCKET");
		assert.ok(await bucket.get(message.raw_key));
		assert.ok(await bucket.get(message.text_key));
		assert.equal((await bucket.list()).objects.length, 2);
		const counts = await db.prepare("SELECT message_count, bytes_used FROM mailboxes WHERE id = 'mbx_a'").first();
		assert.equal(counts.message_count, 1);
		assert.equal(counts.bytes_used, new TextEncoder().encode(raw).byteLength);
		assert.equal((await db.prepare("SELECT message_count FROM threads").first()).message_count, 1);
	});
});

test("sender-forged raw Authentication-Results cannot override Cloudflare transport DMARC", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		const raw = [
			"Authentication-Results: mx.cloudflare.net; dmarc=pass",
			"From: Spoof <spoof@example.com>",
			"To: alpha@tomlab.cn",
			"Message-ID: <forged@example.com>",
			"Subject: Forged",
			"", "untrusted body"
		].join("\r\n");
		await postInbound(mf, { to: "alpha@tomlab.cn", raw,
			headers: { "authentication-results": "mx.cloudflare.net; dmarc=fail" } });
		const row = await db.prepare("SELECT state, dmarc FROM messages").first();
		assert.equal(row.state, "quarantined");
		assert.equal(row.dmarc, "fail");
	});
});

test("DMARC failure is quarantined: not searchable and explicitly unreadable", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		const inbound = await postInbound(mf, {
			to: "alpha@tomlab.cn",
			raw: dmarcFailRaw("spoof@example.com"),
			headers: { "authentication-results": "mx.cloudflare.net; spf=fail; dkim=fail; dmarc=fail" },
		});
		assert.equal(inbound.rejected, null);

		const row = await db
			.prepare("SELECT id, state, quarantine_reason FROM messages WHERE mailbox_id = 'mbx_a'")
			.first();
		assert.equal(row.state, "quarantined");
		assert.equal(row.quarantine_reason, "dmarc_fail");

		const client = await connect(mf, "fixture-consumer-1");
		try {
			const mailbox = await client.callTool({ name: "whoyou_mailbox_get", arguments: {} });
			assert.equal(mailbox.structuredContent.quarantineCount, 1);
			assert.equal(mailbox.structuredContent.messageCount, 1);

			const search = await client.callTool({
				name: "whoyou_mail_search",
				arguments: {},
			});
			assert.deepEqual(search.structuredContent.messages, []);

			const message = await client.callTool({
				name: "whoyou_mail_message_get",
				arguments: { messageId: row.id, include: "text" },
			});
			assert.equal(message.isError, true);
			assert.equal(message.structuredContent.error, "message_quarantined");
		} finally {
			await client.close();
		}
	});
});

test("mail from another account is invisible and indistinguishable from absence", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		await postInbound(mf, {
			to: "alpha@tomlab.cn",
			raw: simpleRaw("private@example.com", "Private", "only for account-a"),
		});
		const row = await db.prepare("SELECT id FROM messages WHERE mailbox_id = 'mbx_a'").first();

		const client = await connect(mf, "fixture-account-b");
		try {
			const whoami = await client.callTool({ name: "whoyou_whoami", arguments: {} });
			assert.equal(whoami.structuredContent.accountId, "account-b");

			const search = await client.callTool({
				name: "whoyou_mail_search",
				arguments: { query: "private" },
			});
			assert.deepEqual(search.structuredContent.messages, []);

			const message = await client.callTool({
				name: "whoyou_mail_message_get",
				arguments: { messageId: row.id },
			});
			assert.equal(message.isError, true);
			assert.equal(message.structuredContent.error, "message_not_found");
		} finally {
			await client.close();
		}
	});
});

test("attachments are listed and inlined only below the configured ceiling", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		await postInbound(mf, { to: "alpha@tomlab.cn", raw: attachmentRaw });
		const row = await db
			.prepare("SELECT id FROM messages WHERE mailbox_id = 'mbx_a'")
			.first();

		const client = await connect(mf, "fixture-consumer-1");
		try {
			const message = await client.callTool({
				name: "whoyou_mail_message_get",
				arguments: { messageId: row.id },
			});
			assert.equal(message.structuredContent.attachments.length, 1);
			const attachment = message.structuredContent.attachments[0];
			assert.equal(attachment.filename, "report.pdf");

			const content = await client.callTool({
				name: "whoyou_mail_attachment_get",
				arguments: { messageId: row.id, attachmentId: attachment.attachmentId },
			});
			assert.equal(content.isError, undefined);
			assert.equal(content.structuredContent.untrusted, true);
			assert.ok(content.structuredContent.contentBase64.length > 0);
			assert.match(content.content[0].text, /UNTRUSTED_EMAIL_CONTENT/);
		} finally {
			await client.close();
		}
	});
});

test("a GBK-labelled message is stored and read back as correct Chinese", async () => {
	// Real GBK bytes: 测试主题 as the subject, 中文 as the body, 测试.txt as the name.
	const gbkSubject = Buffer.from([0xb2, 0xe2, 0xca, 0xd4, 0xd6, 0xf7, 0xcc, 0xe2]);
	const gbkBody = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
	const gbkName = Buffer.from([0xb2, 0xe2, 0xca, 0xd4, 0x2e, 0x74, 0x78, 0x74]);
	const raw = Buffer.concat([
		Buffer.from([
			"From: sender@163.com",
			"To: alpha@tomlab.cn",
			`Subject: =?GBK?B?${gbkSubject.toString("base64")}?=`,
			"Message-ID: <gbk-1@163.com>",
			"MIME-Version: 1.0",
			'Content-Type: multipart/mixed; boundary="b"',
			"",
			"--b",
			'Content-Type: text/plain; charset="gbk"',
			"Content-Transfer-Encoding: 8bit",
			"",
		].join("\r\n") + "\r\n", "latin1"),
		gbkBody,
		Buffer.from([
			"",
			"--b",
			"Content-Type: application/octet-stream",
			`Content-Disposition: attachment; filename*=GBK''`
				+ [...gbkName].map((byte) => "%" + byte.toString(16).toUpperCase()).join(""),
			"Content-Transfer-Encoding: base64",
			"",
			Buffer.from("data").toString("base64"),
			"--b--",
			"",
		].join("\r\n"), "latin1"),
	]);

	await withWorker({}, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		const inbound = await postInbound(mf, {
			to: "alpha@tomlab.cn",
			raw: "",
			rawBase64: raw.toString("base64"),
		});
		assert.equal(inbound.rejected, null);

		const client = await connect(mf, "fixture-consumer-1");
		try {
			const found = await client.callTool({
				name: "whoyou_mail_search",
				arguments: { query: "中文" },
			});
			assert.equal(found.structuredContent.messages.length, 1);
			const summary = found.structuredContent.messages[0];
			assert.equal(summary.subject, "测试主题");

			const message = await client.callTool({
				name: "whoyou_mail_message_get",
				arguments: { messageId: summary.id, include: "text" },
			});
			assert.match(message.structuredContent.body, /中文/);
			assert.doesNotMatch(message.structuredContent.body, /\uFFFD|ï¿½/);
			assert.equal(message.structuredContent.attachments[0].filename, "测试.txt");
		} finally {
			await client.close();
		}
	});
});

test("oversized mail is explicitly rejected with a size code and nothing is written", async () => {
	await withWorker({ MAIL_MAX_RAW_BYTES: "512" }, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		const big = simpleRaw("big@example.com", "Big", "x".repeat(700));
		const result = await postInbound(mf, { to: "alpha@tomlab.cn", raw: big });
		assert.match(result.rejected, /^552 5\.3\.4/);
		const rows = await db.prepare("SELECT COUNT(*) AS total FROM messages").first();
		assert.equal(rows.total, 0);
	});
});

test("MIME structural ceiling causes explicit 552 without persisting a message", async () => {
	await withWorker({ MAIL_MAX_PART_COUNT: "2" }, async ({ mf, db }) => {
		await seedTwoAccounts(db);
		const raw = [
			"From: Alice <alice@example.com>", "To: alpha@tomlab.cn",
			"Message-ID: <limit@example.com>",
			'Content-Type: multipart/mixed; boundary="bound"', "",
			"--bound", "Content-Type: text/plain", "", "one",
			"--bound", "Content-Type: text/plain", "", "two",
			"--bound", "Content-Type: text/plain", "", "three",
			"--bound--", ""
		].join("\r\n");
		const result = await postInbound(mf, { to: "alpha@tomlab.cn", raw });
		assert.match(result.rejected, /^552 5[.]3[.]4/);
		assert.equal((await db.prepare("SELECT COUNT(*) AS total FROM messages").first()).total, 0);
	});
});

test("mailbox quota overflow is an explicit rejection, not silent truncation", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedMailbox(db, {
			id: "mbx_a",
			accountId: "account-a",
			address: "alpha@tomlab.cn",
			localPart: "alpha",
			quotaBytes: 0,
		});
		const result = await postInbound(mf, {
			to: "alpha@tomlab.cn",
			raw: simpleRaw("quota@example.com", "Quota", "body"),
		});
		assert.match(result.rejected, /^552 5\.2\.2/);
		const rows = await db.prepare("SELECT COUNT(*) AS total FROM messages").first();
		assert.equal(rows.total, 0);
	});
});

test("provisioning is idempotent, reserved-word safe and reports address collisions", async () => {
	await withWorker({}, async ({ mf, db }) => {
		await seedMailbox(db, {
			id: "mbx_a",
			accountId: "account-a",
			address: "alpha@tomlab.cn",
			localPart: "alpha",
		});

		const first = await mf.dispatchFetch("https://127.0.0.1/__provision", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ accountId: "account-d", localPart: "delta" }),
		});
		const firstBody = await first.json();
		assert.equal(firstBody.ok, true);
		assert.equal(firstBody.created, true);

		const again = await mf.dispatchFetch("https://127.0.0.1/__provision", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ accountId: "account-d", localPart: "delta" }),
		});
		const againBody = await again.json();
		assert.equal(againBody.ok, true);
		assert.equal(againBody.created, false);
		assert.equal(againBody.mailbox.id, firstBody.mailbox.id);

		const reserved = await mf.dispatchFetch("https://127.0.0.1/__provision", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ accountId: "account-e", localPart: "postmaster" }),
		});
		const reservedBody = await reserved.json();
		assert.equal(reservedBody.ok, false);
		assert.equal(reservedBody.code, "reserved_local_part");

		// A collision is reported instead of being retried with a suffix: the
		// user picks the prefix, the service never invents one.
		const collision = await mf.dispatchFetch("https://127.0.0.1/__provision", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ accountId: "account-f", localPart: "alpha" }),
		});
		const collisionBody = await collision.json();
		assert.equal(collisionBody.ok, false);
		assert.equal(collisionBody.code, "address_taken");
		const stillOne = await db
			.prepare("SELECT COUNT(*) AS total FROM mailboxes WHERE address = ?")
			.bind("alpha@tomlab.cn")
			.first();
		assert.equal(stillOne.total, 1);
	});
});
