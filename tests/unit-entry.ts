export {
	normalizeDomain,
	normalizeLocalPart,
	resolveRecipient,
	RESERVED_LOCAL_PARTS,
} from "../src/mail/address";
export {
	DEFAULT_MAIL_LIMITS,
	resolveMailLimits,
} from "../src/mail/limits";
export {
	MailParseError,
	parseAuthVerdict,
	parseInboundMail,
	sanitizeFilename,
} from "../src/mail/mime";
export { normalizeSearchQuery } from "../src/mail/search";
export {
	DEFAULT_CHARSET,
	decodeBytes,
	decodeStrict,
	decodeUnlabelled,
	hasNonAscii,
	normalizeCharsetLabel,
} from "../src/mail/charset";
export { LOCAL_PART_RULES, decideLocalPart } from "../src/mail/provision";
export { createResendMailSender } from "../src/mail/send";
export {
	SIGNED_DOWNLOAD_TTL_MS,
	buildDownloadUrl,
	createDownloadSigner,
} from "../src/mail/download";
export { ZipArchive } from "../src/mail/zip";
export { DEFAULT_RETENTION, resolveRetention, runRetentionSweep } from "../src/mail/retention";
export { sanitizeHtml } from "../src/mail/sanitize";
export {
	buildDraftContent,
	canonicalDraftPayload,
	draftContentHash,
} from "../src/mail/draft";
export { createCloudAuthConfirmationVerifier } from "../src/mcp/confirmation";
export {
	CredentialCryptoError,
	base64Bytes,
	bytesBase64,
	credentialAad,
	dekWrapAad,
	openSecret,
	parseKek,
	rewrapDek,
	sealSecret,
} from "../src/mail/credential-crypto";
export { resolveCredentialKeys } from "../src/mail/config";
export { mailObjectKeys } from "../src/mail/store";
export {
	DEFAULT_ABUSE_POLICY,
	evaluateAbuse,
	resolveAbusePolicy,
} from "../src/mail/abuse";
export { normalizeRecipient, parseDeliveryReport } from "../src/mail/dsn";
export {
	computeWebhookSignature,
	verifyWebhookSignature,
	webhookSigningPayload,
} from "../src/mail/webhook";
export {
	authInfoFromPrincipal,
	createCloudAuthVerifier,
	principalFromAuthInfo,
} from "../src/mcp/auth";
export {
	CLOUD_AUTH_TOKEN_ISSUER,
	MCP_METADATA_PATH,
	MCP_RESOURCE_PATH,
	WHOYOU_MAIL_SEND_SCOPE,
	WHOYOU_MAIL_WRITE_SCOPE,
	WHOYOU_REQUIRED_SCOPE,
	WHOYOU_SERVICE_AUDIENCE,
	resolveMcpConfig,
} from "../src/mcp/config";
export {
	SERVICE_CAPABILITIES_MANIFEST,
	SERVICE_CAPABILITIES_MANIFEST_VERSION,
	SERVICE_CAPABILITIES_RESOURCE_MIME_TYPE,
	SERVICE_CAPABILITIES_RESOURCE_NAME,
	SERVICE_CAPABILITIES_RESOURCE_URI,
	SERVICE_CAPABILITIES_SCHEMA,
	SERVICE_CAPABILITIES_SCHEMA_VERSION,
	serializeServiceCapabilitiesForScopes,
	serializeServiceCapabilitiesManifest,
	serviceCapabilitiesForScopes,
	visibleToolNames,
} from "../src/mcp/service-capabilities";

export {
	GMAIL_READONLY_SCOPE,
	GMAIL_SCOPES,
	GMAIL_SEND_SCOPE,
	GOOGLE_AUTHORIZATION_ENDPOINT,
	GOOGLE_REVOCATION_ENDPOINT,
	GOOGLE_TOKEN_ENDPOINT,
	OAuthProviderError,
	createGoogleOAuthClient,
	createOAuthState,
	createPkcePair,
	hasRequiredGmailScope,
} from "../src/mail/oauth-client";
export { GmailApiError, createGmailClient } from "../src/mail/gmail-client";
export {
	GraphApiError,
	GRAPH_API_BASE_URL,
	GRAPH_DELTA_PAGE_SIZE,
	createGraphClient,
	encodeMimeBase64,
} from "../src/mail/microsoft-client";
export {
	MICROSOFT_AUTHORITY_HOST,
	MICROSOFT_OIDC_SCOPES,
	MICROSOFT_READ_SCOPE,
	MICROSOFT_SCOPES,
	MICROSOFT_SEND_SCOPE,
	addressFromMicrosoftIdToken,
	buildMicrosoftEndpoints,
	createMicrosoftOAuthClient,
	hasRequiredMicrosoftScope,
	isValidMicrosoftTenant,
} from "../src/mail/microsoft-oauth";
export {
	MICROSOFT_BACKFILL_WINDOW_MS,
	resolveMicrosoftOAuthConfig,
} from "../src/mail/microsoft-link";
export {
	MICROSOFT_BACKFILL_MAX_MESSAGES,
	MICROSOFT_SYNC_MAX_MESSAGES_PER_RUN,
} from "../src/mail/microsoft-sync";
export { buildRfc822Message, encodeRawMessage } from "../src/mail/rfc822";
export { resolveGmailOAuthConfig } from "../src/mail/gmail-link";
export { decodeBase64Url, encodeBase64Url } from "../src/mail/base64url";
export {
	quoteImapString,
	validateRemoteTarget,
} from "../src/mail/remote-target";
export { identityMatchesAddress } from "../src/mail/identity-match";
export {
	LINK_LIMIT_PER_ACCOUNT_HOUR,
	LINK_LIMIT_PER_TARGET_GLOBAL_HOUR,
	LINK_WINDOW_MS,
	LinkThrottleRepository,
	advanceCounters,
	isLinkAllowed,
	linkScopes,
} from "../src/mail/link-throttle";
export {
	CUSTOM_PRESET_ENTRY,
	IMAP_PRESETS,
	listImapPresets,
	resolveImapPreset,
} from "../src/mail/imap-presets";
export {
	ImapError,
	fetchRawMessage,
	openImapSession,
	searchUids,
} from "../src/mail/imap-client";
export { SmtpError, sendSmtpMessage, verifySmtpLogin } from "../src/mail/smtp-client";
export { CONNECT_TIMEOUT_MS, IO_TIMEOUT_MS, MailTransportError } from "../src/mail/socket-transport";
export {
	IMAP_BACKFILL_MAX_MESSAGES,
	IMAP_BACKFILL_WINDOW_MS,
	IMAP_SYNC_MAX_MESSAGES_PER_RUN,
} from "../src/mail/imap-sync";
export {
	JOB_STAGE_COUNT,
	JOB_TEMPLATE_KEYS,
	MAX_ANNOTATION_BODY_CHARS,
	MAX_ANNOTATION_QUOTE_CHARS,
	MAX_BOUNDARY_MESSAGES,
	MAX_STAGE_BODY_CHARS,
	canAcceptStage,
	canActivateJob,
	canEditStage,
	canonicalStagePayload,
	countOpenAnnotations,
	deriveJobStatus,
	isJobRunnable,
	normalizeAgreedSettings,
	normalizeStageBody,
	resolveEffectiveSettings,
	staleAnnotationsForVersion,
	stageContentHash,
	validateAnnotationAnchor,
} from "../src/mail/job-state";
export {
	capLimit,
	filterBySenders,
	narrowFolder,
	resolveJobScope,
} from "../src/mail/job-scope";
export { resolveScheduledSyncProviders } from "../src/mail/scheduled-sync";
export { projectOAuthSyncMetric, scheduledSyncBatchWindow } from "../src/mail/oauth-http";
export {
	OWNER_DEFAULT_INITIAL_PASSWORD,
	OWNER_INITIAL_PASSWORD_MIN_LENGTH,
	OWNER_LOGIN_NAME,
	OWNER_PASSWORD_MAX_LENGTH,
	OWNER_PASSWORD_MIN_LENGTH,
	OWNER_PBKDF2_ITERATIONS,
	OWNER_SESSION_SECONDS,
	digestOwnerPassword,
	isOwnerSession,
	ownerAccountId,
	validateInitialOwnerPassword,
	validateOwnerPassword,
	verifyOwnerPassword,
} from "../src/web/owner-auth";
export {
	APP_SECRET_ENTROPY_BYTES,
	APP_SECRET_MAX_LENGTH,
	APP_SECRET_MIN_LENGTH,
	ApplicationSecretRepository,
	digestAppSecret,
	generateAppSecret,
	isValidAppSecret,
	verifyAppSecret,
} from "../src/application/app-secret";
