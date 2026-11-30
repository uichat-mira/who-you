/**
 * Public IMAP/SMTP endpoint presets for the Web mailbox form (OPS-060).
 *
 * These are documented server names, not user data, so they are safe to render
 * and log. The list only pre-fills host and port; it does not grant anything and
 * the server never branches on the chosen key. Any other standards-compliant
 * server is configured through the same form with the "custom" key, which is the
 * point of supporting generic IMAP/SMTP identities.
 *
 * Ports follow the OPS-056 measurements: 465 is the only submission port that
 * answered for every provider, and 993 is the only IMAP port in use. Every
 * provider here follows the `imap.<domain>` / `smtp.<domain>` convention.
 */

export type ImapPresetKey = "163" | "126" | "qq" | "139" | "189" | "custom";

/** Which identifier the provider expects as the login name. */
export type ImapLoginShape = "address" | "local_part";

export type ImapPreset = {
	key: ImapPresetKey;
	label: string;
	imapHost: string;
	imapPort: number;
	smtpHost: string;
	smtpPort: number;
	loginShape: ImapLoginShape;
	/** Short, user-facing guidance about where the app password comes from. */
	hint: string;
};

const NETEASE_HINT = "在网易邮箱网页版「设置 → POP3/SMTP/IMAP」开启 IMAP/SMTP 并生成授权码。";

type PresetRow = {
	key: ImapPresetKey;
	label: string;
	domain: string;
	loginShape: ImapLoginShape;
	hint: string;
};

const PRESET_ROWS: readonly PresetRow[] = [
	{ key: "163", label: "163 邮箱", domain: "163.com", loginShape: "address", hint: NETEASE_HINT },
	{ key: "126", label: "126 邮箱", domain: "126.com", loginShape: "address", hint: NETEASE_HINT },
	{ key: "qq", label: "QQ 邮箱", domain: "qq.com", loginShape: "address",
		hint: "在 QQ 邮箱「设置 → 账号 → POP3/IMAP 服务」开启并生成 16 位授权码。" },
	{ key: "139", label: "139 邮箱", domain: "139.com", loginShape: "address",
		hint: "在 139 邮箱「设置 → 客户端设置」开启 IMAP/SMTP 并生成授权码。" },
	{ key: "189", label: "189 邮箱", domain: "189.cn", loginShape: "local_part",
		hint: "在 189 邮箱「设置 → 客户端设置」开启 IMAP/SMTP 并生成授权码；登录名填手机号（@ 前面的部分）。" },
];

const buildPreset = (row: PresetRow): ImapPreset => ({
	key: row.key,
	label: row.label,
	imapHost: `imap.${row.domain}`,
	imapPort: 993,
	smtpHost: `smtp.${row.domain}`,
	smtpPort: 465,
	loginShape: row.loginShape,
	hint: row.hint,
});

export const IMAP_PRESETS: readonly ImapPreset[] = PRESET_ROWS.map(buildPreset);

const CUSTOM_PRESET: ImapPreset = {
	key: "custom",
	label: "其他 IMAP/SMTP 邮箱",
	imapHost: "",
	imapPort: 993,
	smtpHost: "",
	smtpPort: 465,
	loginShape: "address",
	hint: "填写服务商提供的 IMAP/SMTP 主机与端口；端口仅支持 IMAP 993（或 143）与 SMTP 465/587。",
};

export const CUSTOM_PRESET_KEY = CUSTOM_PRESET.key;

/** The generic endpoint form, always available. */
export const CUSTOM_PRESET_ENTRY: ImapPreset = CUSTOM_PRESET;

/** Returns the preset for a submitted key, or null when the key is unknown. */
export function resolveImapPreset(key: string | null | undefined): ImapPreset | null {
	const normalized = (key ?? "").trim().toLowerCase();
	if (normalized === CUSTOM_PRESET.key) return CUSTOM_PRESET;
	return IMAP_PRESETS.find((preset) => preset.key === normalized) ?? null;
}

/** Every preset a user can pick, including the generic one. */
export function listImapPresets(): readonly ImapPreset[] {
	return [...IMAP_PRESETS, CUSTOM_PRESET];
}
