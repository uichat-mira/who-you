# 自填 IMAP/SMTP 服务商兼容矩阵（OPS-056）

> 状态：**证据文档**。记录实测结果与由此推出的实现约束；不代表任何 provider 已接入验收。
> 探测工具：[`scripts/probe-imap-smtp.mjs`](../../scripts/probe-imap-smtp.mjs)（只读，不发信、不改邮箱、不落凭据）。

## 1. 为什么需要这份矩阵

OPS-056 的唯一产出是可复核证据。在改 `src/mail/` 之前必须回答四个问题：

1. IMAP 993 与 SMTP 提交端口在当前出口是否可达；
2. IMAP 服务端是否广播 RFC 2971 `ID` 扩展（网易系不发 `ID` 会以 `Unsafe Login` 拒绝 `SELECT`）；
3. 登录标识是完整地址还是仅本地部分（189 官方文档写「仅输入 @ 前面的部分」）；
4. SMTP 提供哪些 AUTH 机制，`AUTH` 是否真的通过。

## 2. 探测方法

```
node scripts/probe-imap-smtp.mjs --phase preflight [--provider <name>]... [--out result.json]
node scripts/probe-imap-smtp.mjs --phase preflight --imap mail.example.com:993 --smtp mail.example.com:465
PROBE_ADDRESS=... PROBE_SECRET=... node scripts/probe-imap-smtp.mjs --phase auth --provider 189
```

- `preflight`：TLS 建连、greeting、`CAPABILITY` / `EHLO`，**不含任何凭据**。
- `auth`：追加 `LOGIN`、`SELECT`（有 `ID` / 无 `ID` 各一次）、SMTP `AUTH`。仍不发信、不 `STORE`/`EXPUNGE`、不取正文。
- 凭据只从环境变量读，报告里只留 `addressShape`（`full_address` / `local_part`）与长度，不回显地址或密码。
- TLS 一律 `rejectUnauthorized: true`，与产品侧「绝不降级明文」一致。
- 预设只是便利，**任意符合标准的服务器**都可用 `--imap` / `--smtp` 直接探测，端口仍受产品白名单约束（IMAP 993/143、SMTP 465/587）。

## 3. 实测结果（2026-11-29，本地 Node v26.13.1）

| 服务商 | IMAP 993 | TLS | `ID` 广播 | IMAP `AUTH=` | SMTP 465 | SMTP 587 | SMTP AUTH 机制 |
|---|---|---|---|---|---|---|---|
| 163 | 通 | 1.3 | 是 | `XOAUTH2` | 通 | TCP 可连但**无 greeting** | `LOGIN PLAIN XOAUTH2` |
| 126 | 通 | 1.3 | 是 | `XOAUTH2` | 通 | TCP 可连但**无 greeting** | `LOGIN PLAIN XOAUTH2` |
| QQ | 通 | 1.3 | 是 | `PLAIN LOGIN XOAUTH2` | 通 | 通 | `LOGIN PLAIN XOAUTH XOAUTH2` |
| 139 | 通 | 1.2 | 是 | **未广播** | 通 | 连接超时 | `LOGIN PLAIN` |
| 189 | 通 | 1.3 | 是 | `KERBEROS_V4` | 通 | 通 | **仅 `LOGIN`** |

原始证据字段：`imap.capabilities`、`imap.greeting`、`smtp.attempts[].capabilities`、`smtp.preferred`。

同一出口下 `smtp.gmail.com` 的 465/587 均连接超时，说明 SMTP 可达性随出口而变，本地结果不能代替 Worker 侧结论（见 4.5）。

## 4. 由证据推出的实现约束

### 4.1 必须发 `ID`，且五家全部广播了它

163/126/QQ/139/189 的 `CAPABILITY` 均含 `ID`。因此 `ID` 不是网易特例，而是一条通用能力：**按 CAPABILITY 决定是否发送，不按域名判断**。这同时避免了 MOB-109/MOB-113 正在清理的「按 serviceId / 前缀写业务特判」模式。

注意：`ID` 广播存在只说明服务器支持；`SELECT` 是否真的因缺少 `ID` 被拒，必须由 `--phase auth` 用真实账号确认（`selectBeforeId.failureClass === "unsafe_login"` 才算实证）。

### 4.2 IMAP 认证不能依赖 `AUTH=` 广播

- 163/126 只广播 `AUTH=XOAUTH2`；
- 139 完全没有 `AUTH=`，也没有 `SASL-IR`；
- 189 只广播 `AUTH=KERBEROS_V4`。

前三者都无法用 `AUTHENTICATE PLAIN` 登录，只有 `LOGIN` 命令可用。现有 `openImapSession` 正是走 `LOGIN`，方向正确；**实现上不得改成 `AUTHENTICATE`，也不得因 `AUTH=` 不含 PLAIN 就提前判失败**。

### 4.3 SMTP 提交端口：默认 465，587 不可依赖

- 163/126 的 587 能完成 TCP 握手但**永不发 greeting**（`greeting_timeout`），STARTTLS 走不通；
- 139 的 587 直接连接超时；
- 只有 QQ 与 189 的 587 可用。

结论：预设必须把 465 作为首选，587 仅作为用户手动选择的备选。

### 4.4 189 只支持 `AUTH LOGIN`

189 的 `EHLO` 只返回 `AUTH LOGIN`。现有 `sendSmtpMessage` 先试 `AUTH PLAIN`、失败再回退 `LOGIN`：功能上可用（首包会被拒后回退），但会多一次失败往返，且在部分服务端会触发失败计数。**建议按 `EHLO` 广播的机制选择，`LOGIN` 是 189 的唯一有效路径。**（此项归 OPS-058/059 处理，本卡不改代码。）

### 4.5 出口决定可行性，必须在 Worker 侧复测

Gmail 的 465/587 在本次本地出口**全部超时**，而 163/126 的 465 正常。这说明 SMTP 可达性随出口而变，本地结论不能替代 Cloudflare Worker 出口的结论。**`preflight` 必须在真实 Worker 运行环境再跑一次，才能判定生产可行性。** 这是唯一无法靠改代码解决的风险项。

### 4.6 139 的 TLS 版本较低

`imap.139.com` 协商到 TLSv1.2（其余为 1.3）。现有 `socket-transport` 未强制最低版本，无需改动；但记录在案，避免后续误加 `minVersion: TLSv1.3` 把 139 排除。

## 5. 未覆盖项

- **登录标识形态**（完整地址 vs 本地部分）已由 OPS-062 用 QQ 真实账号实证为「完整地址」；163/126/139/189 仍未逐家实证。
- **`ID` 是否为 `SELECT` 的前置条件**：QQ 不需要；网易系仍待真实账号。
- **中文编码**（`gb2312` / `gbk` / `gb18030`）与附件名已在 OPS-061 处理，见下节。
- **限流与配额**：国内服务商对高频拉取有阈值，归 OPS-062 真实接入验收。
- **真实收信/发信**：本卡明确不做，需独立授权。

## 5.2 绑定限流（OPS-062）

`CREDENTIAL-SECURITY-CONTRACT §5.4` 要求绑定提交不能成为无限次的密码预言机。此前 `linkImapIdentity` 每次都会直接打开 socket，等于没有任何上限；OPS-062 补上固定窗口计数：

| 维度 | 上限 | 说明 |
| --- | --- | --- |
| 每账号 | 10 次 / 小时 | 换目标也不放宽 |
| 每目标主机（全账号） | 10 次 / 小时 | 换账号不能绕过 |
| 窗口 | 1 小时固定窗 | 到期即归零，不需要额外重置 |

- 计数键：`account:<accountId>`、`target-global:<host>`；IMAP 与 SMTP 主机分别计数，同一主机出现两次只算一个。
- 主机名统一小写；主机只作为行键，**不写日志、不进错误、不回显**。
- 超限返回固定码 `link_rate_limited`（MCP）与 `imap_link_rate_limited`（Web），且**不打开任何 socket**。
- 计数表 `imap_link_attempts` 只存 `scope / window_started_at / attempts`，由每日 retention 清理过期窗口。

## 5.3 真实出口与真实账号（OPS-062）

证据于 2026-12-01 采集。报告文件不含账号、密码或认证码，只保留结构字段。

**本地出口（`--phase auth`，QQ 真实账号）**

| 检查 | 结果 |
| --- | --- |
| IMAP `imap.qq.com:993` | TLSv1.3、证书通过、`LOGIN` OK、`SELECT INBOX` OK（无需先发 `ID`） |
| SMTP `smtp.qq.com:465` | TLSv1.3、`EHLO` 广播 `AUTH LOGIN PLAIN XOAUTH XOAUTH2`、`AUTH PLAIN` 返回 235 |
| 登录形态 | `full_address`（与 `identityMatchesAddress` 的地址形态假设一致） |

**Worker 出口（workerd 24，真实 `cloudflare:sockets`）**

用生产 `createSocketTransport()` + `openImapSession()` / `verifySmtpLogin()` 在 workerd 内直连真实服务器，不使用 fake transport：

| 路径 | 结果 |
| --- | --- |
| IMAP `imap.qq.com:993` | 200，`uidValidity=1794476953`、`uidNext=6679`，耗时 493 ms |
| SMTP `smtp.qq.com:465` | 200，`AUTH` 通过，耗时 334 ms |

两项同时证明：Worker 出口到 QQ 的 993/465 可达；600 ms 内完成 IMAP 登录 + `SELECT` 与 SMTP 登录，远低于 `CONNECT_TIMEOUT_MS=10s` / `IO_TIMEOUT_MS=30s`。

**TLS 主机名校验的真实行为**（容易被误读，单独记录）：

- `startTls()` **不带** `expectedServerHostname` 时也会连接成功——主机名校验不是平台自动完成的；
- 带**错误**的 `expectedServerHostname` 时握手不报错，但读取立即得到空字节，表现为「连接成功却收不到 greeting」；
- 因此 `socket-transport` 必须显式传入主机名，这一行为已由现有实现保证，且不能改成「连接成功即认为安全」。

## 5.1 中文编码（OPS-061）

国内服务商发来的邮件大量使用 GB 系编码，实测得到的处理规则：

| 场景 | 处理 |
| --- | --- |
| `charset=gb2312` / `gbk` / `gb18030` / `x-gbk` / `GB_2312-80` / `csgb2312` | 平台原生支持，按声明解码 |
| `charset=cp936` / `ms936` / `windows-936` / `euc-cn` / `gb2312-80` | 平台拒绝这些标签，统一映射到 `gbk`（同一字节空间的超集） |
| 正文 charset 声明 | **声明优先**。GBK 双字节同时也是合法 UTF-8 序列，先试 UTF-8 会把正确标注的 GBK 正文变成「看起来像中文」的错字 |
| 声明不可用 / 字节不合法 | 依次退回严格 UTF-8、windows-1252，保证单字节损坏不会丢掉整封邮件 |
| 正文完全无 charset | 严格 UTF-8 → GB18030（GB2312/GBK 的超集）→ windows-1252 |
| `=?GBK?B?` / `=?gb2312?Q?` 主题 | 按 encoded word 声明解码，相邻词不插空格 |
| 未编码的 8bit 主题/附件名 | 同上「无 charset」顺序；这是旧版客户端的行为 |
| `filename*=GBK''...` / `filename*0*/*1*` | 按 RFC 2231 拼接续段，charset 取第一段；缺 charset 前缀时走无标签顺序 |
| 续段不从 `*0*` 开始、或索引超过 3 位 | 拒绝拼装，文件名退回 `attachment` |
| 发信主题 / 显示名 | RFC 2047 encoded word，每个词 ≤ 75 字符，折行后每行 ≤ 78 字符 |

发信侧的旧实现把整段 base64 塞进一个 encoded word；90 字节的中文主题会变成 150 字符以上的单行，严格解析器会截断，这也是「中文主题被切断」的来源。现在按 4 的倍数切分 payload 并折行，同一个读取器回读可得到原文。

## 6. 结论

五家国内服务商的 IMAP 993 与 SMTP 465 在本地出口均可用，且全部广播 `ID`。产品侧无需为某一家写业务分支，需要的是三处通用能力：

1. 按 `CAPABILITY` 发送 `ID`（OPS-057）；
2. 绑定与发信都不假定登录名等于完整地址（OPS-058）；
3. 按 `EHLO` 选择 SMTP AUTH 机制、默认 465（OPS-058/059）。

预设之外的服务商走同一条通用路径，因此上述三条能力同时决定「任意 IMAP/SMTP 邮箱」能否接入。

生产可行性仍待两件事：Worker 出口复跑 `preflight`，以及真实账号的 `auth` 阶段证据。
