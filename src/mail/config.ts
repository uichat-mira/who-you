import type { McpEnv } from "../mcp/config";
import type { ApplicationEnv } from "../application/instance";
import { resolveMcpConfig } from "../mcp/config";
import { normalizeDomain } from "./address";
import { resolveAbusePolicy, type AbuseLimitEnv, type AbusePolicy } from "./abuse";
import {
	resolveMailLimits,
	type MailLimitEnv,
	type MailLimits,
} from "./limits";
import { DraftRepository } from "./draft-store";
import { CredentialRepository, type CredentialKeys } from "./credentials";
import { parseKek } from "./credential-crypto";
import { createGmailClient, type GmailClient } from "./gmail-client";
import { resolveGmailOAuthConfig } from "./gmail-link";
import { createGraphClient, type GraphClient } from "./microsoft-client";
import { resolveMicrosoftOAuthConfig } from "./microsoft-link";
import {
	createMicrosoftOAuthClient,
	type MicrosoftOAuthClient,
} from "./microsoft-oauth";
import { createGoogleOAuthClient, type GmailOAuthClient } from "./oauth-client";
import { OAuthStateRepository } from "./oauth-state";
import { LinkThrottleRepository } from "./link-throttle";
import { RemoteTargetRepository } from "./remote-targets";
import { JobRepository } from "./job-store";
import { resolveRetention, type RetentionEnv, type RetentionPolicy } from "./retention";
import { createSocketTransport, type MailTransport } from "./socket-transport";
import { MailRepository } from "./store";
import { SyncStateRepository } from "./sync-state";

/**
 * Deployed binding surface for this slice. Storage bindings are optional in the
 * type only so that misconfigured deployments fail closed at runtime instead of
 * failing typecheck; they are not optional for any mail-serving path.
 */
export type WhoYouEnv = ApplicationEnv & McpEnv &
	MailLimitEnv &
	AbuseLimitEnv &
	RetentionEnv & {
		DB?: D1Database;
		MAIL_BUCKET?: R2Bucket;
		MAIL_DOMAIN?: string;
		/** Base64url-encoded 32-byte AES-GCM key for the browser-only Cloud Auth session. */
		WHOYOU_WEB_SESSION_KEY?: string;
		/**
		 * Optional deployment override for the instance-local Owner bootstrap
		 * password. When absent, first login uses the one-time default `123456`;
		 * the stored row keeps only a PBKDF2 digest and forces a password change.
		 */
		WHOYOU_OWNER_INITIAL_PASSWORD?: string;
		/** Cloudflare Email Service binding; send is closed when it is absent. */
		MAIL_EMAIL_SEND?: SendEmail;
		/**
		 * Resend API key. Preferred over `MAIL_EMAIL_SEND` when present; Resend
		 * needs no MX change, so it coexists with Cloudflare Email Routing.
		 */
		MAIL_RESEND_API_KEY?: string;
		/**
		 * HMAC key for short-lived attachment/export links. Absent or shorter
		 * than 32 characters closes the signed-download capability entirely.
		 */
		MAIL_SIGNING_KEY?: string;
		/**
		 * HMAC key for the internal relay delivery callback. Absent or shorter
		 * than 32 characters closes the callback entirely (503, fail-closed).
		 */
		MAIL_INTERNAL_WEBHOOK_SECRET?: string;
		/** Base64 32-byte KEK sealing third-party credentials. Absent closes S7. */
		MAIL_CREDENTIAL_KEK?: string;
		MAIL_CREDENTIAL_KEK_VERSION?: string;
		/** Previous KEK kept for one rotation window. */
		MAIL_CREDENTIAL_KEK_PREVIOUS?: string;
		MAIL_CREDENTIAL_KEK_PREVIOUS_VERSION?: string;
		/** Google OAuth client for Gmail linking; all three are required. */
		GMAIL_OAUTH_CLIENT_ID?: string;
		GMAIL_OAUTH_CLIENT_SECRET?: string;
		GMAIL_OAUTH_REDIRECT_URI?: string;
		/** Microsoft identity platform client for Outlook linking. */
		MICROSOFT_OAUTH_CLIENT_ID?: string;
		MICROSOFT_OAUTH_CLIENT_SECRET?: string;
		MICROSOFT_OAUTH_REDIRECT_URI?: string;
		/** Authority tenant; defaults to `common` (any work or personal account). */
		MICROSOFT_OAUTH_TENANT?: string;
		/**
		 * Comma-separated allowlist for the five-minute scheduled sweep, e.g.
		 * `gmail`. Empty or absent means every provider is closed (fail-closed);
		 * Microsoft and IMAP/SMTP must be enabled explicitly and separately.
		 */
		MAIL_SCHEDULE_SYNC_PROVIDERS?: string;
	};

export type MailServices = {
	repository: MailRepository;
	drafts: DraftRepository;
	limits: MailLimits;
	/** `null` when MAIL_DOMAIN is missing or invalid; inbound stays closed. */
	domain: string | null;
	/** `null` when MAIL_SIGNING_KEY is missing or too short. */
	signingKey: string | null;
	retention: RetentionPolicy;
	abuse: AbusePolicy;
	/** Public resource URL used as the origin of signed download links. */
	resourceUrl: URL | null;
	credentials: CredentialRepository;
	/** `null` when MAIL_CREDENTIAL_KEK is missing or not a base64 32-byte key. */
	credentialKeys: CredentialKeys | null;
	oauthStates: OAuthStateRepository;
	syncStates: SyncStateRepository;
	/** `null` when the Google OAuth client env is incomplete. */
	oauth: GmailOAuthClient | null;
	/** `null` when OAuth is not configured; both are built together. */
	gmail: GmailClient | null;
	/** The exact redirect URI registered with Google, echoed on the callback. */
	gmailRedirectUri: string | null;
	/** `null` when the Microsoft OAuth client env is incomplete. */
	microsoftOauth: MicrosoftOAuthClient | null;
	/** `null` when Microsoft OAuth is not configured; both are built together. */
	microsoft: GraphClient | null;
	/** The exact redirect URI registered with Microsoft, echoed on the callback. */
	microsoftRedirectUri: string | null;
	/** Socket transport for user-supplied IMAP/SMTP identities (S7e). */
	transport: MailTransport;
	/** IMAP/SMTP endpoint rows for `imap_smtp` identities (S7e). */
	remoteTargets: RemoteTargetRepository;
	/** Fixed-window counters that bound IMAP/SMTP link attempts (OPS-062). */
	linkThrottle: LinkThrottleRepository;
	/** Mail job contract storage (S8b). */
	jobs: JobRepository;
};

export type MailServicesResult =
	| { ok: true; services: MailServices }
	| { ok: false; reason: "mail_storage_not_configured" };

const parseVersion = (raw: string | undefined, fallback: number): number => {
	const value = Number.parseInt((raw ?? "").trim(), 10);
	return Number.isInteger(value) && value > 0 ? value : fallback;
};

/**
 * Resolves the KEK ring. A missing or malformed current KEK closes third-party
 * credentials entirely instead of storing material that cannot be unsealed.
 */
export function resolveCredentialKeys(env: WhoYouEnv): CredentialKeys | null {
	const current = parseKek(env.MAIL_CREDENTIAL_KEK);
	if (!current) return null;
	const version = parseVersion(env.MAIL_CREDENTIAL_KEK_VERSION, 1);
	const previous = parseKek(env.MAIL_CREDENTIAL_KEK_PREVIOUS);
	const previousVersion = parseVersion(env.MAIL_CREDENTIAL_KEK_PREVIOUS_VERSION, 0);
	return {
		current: { version, kek: current },
		previous:
			previous && previousVersion > 0 && previousVersion !== version
				? { version: previousVersion, kek: previous }
				: null,
	};
}

export function createMailServices(
	env: WhoYouEnv,
	options: { transport?: MailTransport } = {},
): MailServicesResult {
	if (!env.DB || !env.MAIL_BUCKET) {
		return { ok: false, reason: "mail_storage_not_configured" };
	}
	const signingKey = (env.MAIL_SIGNING_KEY ?? "").trim();
	const mcpConfig = resolveMcpConfig(env);
	const gmailConfig = resolveGmailOAuthConfig(env);
	const microsoftConfig = resolveMicrosoftOAuthConfig(env);
	return {
		ok: true,
		services: {
			repository: new MailRepository(env.DB, env.MAIL_BUCKET),
			drafts: new DraftRepository(env.DB),
			limits: resolveMailLimits(env),
			domain: normalizeDomain(env.MAIL_DOMAIN ?? ""),
			signingKey: signingKey.length >= 32 ? signingKey : null,
			retention: resolveRetention(env),
			abuse: resolveAbusePolicy(env),
			resourceUrl: mcpConfig.ok ? mcpConfig.config.resourceUrl : null,
			credentials: new CredentialRepository(env.DB),
			credentialKeys: resolveCredentialKeys(env),
			oauthStates: new OAuthStateRepository(env.DB),
			syncStates: new SyncStateRepository(env.DB),
			oauth: gmailConfig ? createGoogleOAuthClient(gmailConfig) : null,
			gmail: gmailConfig ? createGmailClient() : null,
			gmailRedirectUri: gmailConfig?.redirectUri ?? null,
			microsoftOauth: microsoftConfig ? createMicrosoftOAuthClient(microsoftConfig) : null,
			microsoft: microsoftConfig ? createGraphClient() : null,
			microsoftRedirectUri: microsoftConfig?.redirectUri ?? null,
			transport: options.transport ?? createSocketTransport(),
			remoteTargets: new RemoteTargetRepository(env.DB),
			linkThrottle: new LinkThrottleRepository(env.DB),
			jobs: new JobRepository(env.DB),
		},
	};
}
