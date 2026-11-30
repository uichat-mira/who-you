import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { Miniflare } from "miniflare";
import { migrationStatements } from "./workerd-harness.mjs";

const origin = "https://mail-instance.example";
const appId = "app-fixture-instance";
const secret = randomBytes(32).toString("base64url");

const instanceBindings = (instanceOrigin, instanceAppId, instanceSecret, revision = "2") => ({
  WHOYOU_APP_ID: instanceAppId,
  WHOYOU_APP_SECRET: instanceSecret,
  WHOYOU_MANIFEST_REVISION: revision,
  MCP_RESOURCE_URL: instanceOrigin + "/mcp",
});

/** Boots the real Worker with the same public/ asset tree the build packages. */
const createInstance = async (instanceOrigin, instanceAppId, instanceSecret) => {
  const mf = new Miniflare({
    modules: true,
    scriptPath: "dist/worker.mjs",
    compatibilityDate: "2026-08-06",
    cf: false,
    bindings: instanceBindings(instanceOrigin, instanceAppId, instanceSecret),
    d1Databases: ["DB"],
    assets: {
      directory: resolve("public"),
      // The platform router invokes the Worker when no asset matches.
      routerConfig: { has_user_worker: true },
    },
  });
  const db = await mf.getD1Database("DB");
  await db.batch(
    migrationStatements("migrations/0014_application_app_secret.sql")
      .map((statement) => db.prepare(statement)),
  );
  return mf;
};

/** Reads the PNG IHDR chunk without adding an image dependency. */
function assertPng(bytes, width, height) {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(new TextDecoder().decode(bytes.subarray(12, 16)), "IHDR");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(16), width);
  assert.equal(view.getUint32(20), height);
  assert.equal(bytes[24], 8, "PNG must stay 8-bit");
  assert.equal(bytes[25], 6, "PNG must stay RGBA");
}

test("real Worker publishes the instance declaration and verifies only the configured proof", async () => {
  const mf = await createInstance(origin, appId, secret);
  try {
    const r = await mf.dispatchFetch(origin + "/.well-known/mira-application");
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const body = await r.text();
    assert.ok(!body.includes(secret));
    const manifest = JSON.parse(body);
    assert.equal(manifest.appId, appId);
    assert.equal(manifest.manifestRevision, 2);
    assert.equal(manifest.name, "狐邮 Who You");
    assert.equal(manifest.services[0].name, "狐邮邮件服务");
    assert.notEqual(manifest.name, manifest.services[0].name);
    assert.equal(manifest.iconUrl, origin + "/brand/icon/icon-120.png");
    const icon = new URL(manifest.iconUrl);
    assert.equal(icon.protocol, "https:");
    assert.equal(icon.origin, origin);
    assert.equal(icon.pathname, "/brand/icon/icon-120.png");
    assert.equal(icon.username, "");
    assert.equal(icon.password, "");
    assert.equal(icon.search, "");
    assert.equal(icon.hash, "");
    assert.deepEqual(manifest.oauth, { clientId: origin + "/oauth-client", redirectUris: [origin + "/auth/callback"] });
    assert.equal(manifest.services[0].resource, origin + "/mcp");
    assert.equal(manifest.services[0].protocol.version, "2026-07-28");
    assert.deepEqual(manifest.services[0].scopes, ["whoyou.read"]);
    assert.ok(manifest.services[0].capabilities.flatMap(cap => cap.toolRefs).includes("whoyou_mail_search"));
    const declaredTools = new Set(
      manifest.services[0].capabilities.flatMap(cap => cap.toolRefs),
    );
    const governance = manifest.services[0].toolGovernance;
    assert.ok(Array.isArray(governance) && governance.length > 0);
    for (const entry of governance) {
      assert.deepEqual(Object.keys(entry).sort(), ["riskHints", "toolRef"]);
      assert.deepEqual(entry.riskHints, ["sensitive-data-read"]);
      assert.ok(declaredTools.has(entry.toolRef), `${entry.toolRef} must be declared`);
      assert.equal("scopes" in entry, false);
      assert.equal("confirmation" in entry, false);
    }
    assert.equal(
      governance.some(entry => entry.toolRef === "whoyou_mail_send"),
      false,
      "send is not a read capability and cannot inherit a read-risk hint",
    );
    assert.equal(
      governance.some(entry => entry.toolRef === "whoyou_mail_export"),
      false,
      "export creates an archive and is not declared as a read-only capability",
    );
    assert.deepEqual(
      [...declaredTools].sort(),
      governance.map(entry => entry.toolRef).sort(),
      "every declared read tool must have exactly one governance entry",
    );

    const image = await mf.dispatchFetch(manifest.iconUrl);
    assert.equal(image.status, 200);
    assert.match(image.headers.get("content-type"), /^image\/png(?:;|$)/i);
    assert.equal(image.headers.get("location"), null);
    assert.equal(image.headers.get("www-authenticate"), null);
    assert.equal(image.headers.getSetCookie().length, 0);
    assertPng(new Uint8Array(await image.arrayBuffer()), 120, 120);

    const verify = (data, headers = {}) => mf.dispatchFetch(manifest.registrationVerification.endpoint, {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data),
    });
    const success = await verify({ appId, appSecret: secret });
    assert.equal(success.status, 200);
    assert.deepEqual(await success.json(), { ok: true, appId });
    for (const data of [
      { appId: "app-other-instance", appSecret: secret },
      { appId, appSecret: "invalid-fixture-secret" },
      { appId, appSecret: secret, managementToken: "not-allowed" },
      { appId, appSecret: "x".repeat(5000) },
    ]) assert.equal((await verify(data)).status, 403);
    assert.equal((await verify({ appId, appSecret: secret }, { origin })).status, 403);
    assert.equal((await mf.dispatchFetch("https://another.example/.well-known/mira-application")).status, 404);
  } finally { await mf.dispose(); }
});

test("a second instance derives its icon from its own origin without changing the declaration revision", async () => {
  const secondOrigin = "https://mail-second.example";
  const secondAppId = "app-fixture-second";
  const secondSecret = randomBytes(32).toString("base64url");
  const mf = await createInstance(secondOrigin, secondAppId, secondSecret);
  try {
    const r = await mf.dispatchFetch(secondOrigin + "/.well-known/mira-application");
    assert.equal(r.status, 200);
    const manifest = await r.json();
    assert.equal(manifest.appId, secondAppId);
    assert.equal(manifest.manifestRevision, 2);
    assert.equal(manifest.name, "狐邮 Who You");
    assert.equal(manifest.services[0].name, "狐邮邮件服务");
    assert.equal(manifest.iconUrl, secondOrigin + "/brand/icon/icon-120.png");
    assert.notEqual(manifest.iconUrl, origin + "/brand/icon/icon-120.png");
    assert.equal(new URL(manifest.iconUrl).origin, secondOrigin);

    const image = await mf.dispatchFetch(manifest.iconUrl);
    assert.equal(image.status, 200);
    assert.match(image.headers.get("content-type"), /^image\/png(?:;|$)/i);
    assertPng(new Uint8Array(await image.arrayBuffer()), 120, 120);
  } finally { await mf.dispose(); }
});

test("unconfigured instance never publishes or accepts registration", async () => {
  const mf = new Miniflare({
    modules: true,
    scriptPath: "dist/worker.mjs",
    compatibilityDate: "2026-08-06",
    cf: false,
    bindings: instanceBindings(origin, appId, ""),
  });
  try {
    assert.equal((await mf.dispatchFetch(origin + "/.well-known/mira-application")).status, 503);
  } finally { await mf.dispose(); }
});
