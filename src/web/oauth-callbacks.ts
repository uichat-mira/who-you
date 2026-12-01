// D1 arbitrates across isolates, not just concurrent requests in one Worker.
// A pending claim is never taken over: an interrupted exchange may already
// have consumed the code at Mira ID. Restarting login is the safe recovery.
export type CallbackResult = { status: number; result: string };
type CallbackRow = { receipt: string; status: number | null; result: string | null };

export async function callbackDigest(...parts: string[]): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify(parts))));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export class OAuthCallbackRepository {
  constructor(private readonly db: D1Database) {}

  async sweep(now = Date.now()): Promise<void> {
    await this.db.prepare("DELETE FROM web_oauth_callbacks WHERE expires_at <= ?").bind(now).run();
  }

  async claim(key: string, receipt: string, expiresAt: number): Promise<boolean> {
    const result = await this.db.prepare(
      "INSERT INTO web_oauth_callbacks (transaction_key, receipt, expires_at) VALUES (?, ?, ?) ON CONFLICT(transaction_key) DO NOTHING",
    ).bind(key, receipt, expiresAt).run();
    return result.meta.changes === 1;
  }

  async finish(key: string, result: CallbackResult): Promise<void> {
    const updated = await this.db.prepare(
      "UPDATE web_oauth_callbacks SET status = ?, result = ? WHERE transaction_key = ? AND status IS NULL",
    ).bind(result.status, result.result, key).run();
    if (updated.meta.changes !== 1) throw new Error("OAuth callback result unavailable");
  }

  async wait(key: string, receipt: string): Promise<CallbackResult | null> {
    // Two upstream calls have 5s deadlines each. Never poll indefinitely.
    const deadline = Date.now() + 12_000;
    do {
      const row = await this.db.prepare(
        "SELECT receipt, status, result FROM web_oauth_callbacks WHERE transaction_key = ? AND expires_at > ?",
      ).bind(key, Date.now()).first<CallbackRow>();
      if (!row) return null;
      if (row.receipt !== receipt) return { status: 409, result: "login_incomplete" };
      if (row.status !== null && row.result !== null) return { status: row.status, result: row.result };
      await new Promise<void>(resolve => setTimeout(resolve, 350));
    } while (Date.now() < deadline);
    return null;
  }
}
