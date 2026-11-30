# 狐邮 · Mira ID 应用实例 V1

OPS-048 实现合同；部署验收另行记录。每个部署独立配置稳定 APP_ID、HTTPS origin 与登记 AppSecret，不再使用管理员预注册或管理 token。

## 部署绑定
- WHOYOU_APP_ID：部署时生成的稳定随机标识（例如 UUID），不能随 Worker 重启生成。迁移已有实例时保持不变。
- WHOYOU_APP_SECRET：部署时用安全随机数生成至少 32 字节并通过秘密管理系统存放；仅用于登记验证，不是 OAuth client_secret。它同时是尚未发生实例内轮换时的 bootstrap Secret；不要输出到日志、源码或公开页面。
- WHOYOU_MANIFEST_REVISION：正整数；除顶层 `iconUrl` 外的声明变更须递增，用户需重新授权。纯图标变更保持现有修订号，按下文图标刷新流程处理。
- MCP_RESOURCE_URL：部署自身精确 HTTPS /mcp URI。网页、回调、OAuth clientId、manifest 和 resource 均从同一 origin 派生。
- CLOUD_AUTH_ISSUER / CLOUD_AUTH_JWKS_URL：可信 Mira ID HTTPS 授权服务器及公钥。
- WHOYOU_WEB_SESSION_KEY：部署独立的 32 字节 AES-GCM cookie 密钥。已有旧格式会话不能迁移；重新登录。
- 原有 D1/R2、提供商凭据、同步配置不变。

## 登记与登录
在 Mira ID 我的应用中输入 HTTPS Origin、APP_ID、AppSecret。公开 GET /.well-known/mira-application 自动声明回调和只读 mail 服务；POST /mira/verify-registration 只接受精确 appId 与当前有效 AppSecret，并仅返回 ok/appId。部署验证使用 Cloud Auth 当前合同，不能把 AppSecret 传给 OAuth。

## 应用图标与品牌元信息（OPS-057）
公开 manifest 顶层 `iconUrl` 使用本实例的已验证 Origin 派生，指向既有品牌资产 `/brand/icon/icon-120.png`（源文件 `public/brand/icon/icon-120.png`）。不新增图标上传、代理或第二份品牌副本，也不硬编码生产域名。Mira ID 只保存并投影该 URL 为授权目录的可选 `appIconUrl`，不抓取图片；图标是展示元信息，不证明身份、所有权或服务授权。

顶层 `name` 是应用名（当前「狐邮 Who You」），`services[].name` 是服务名（当前「狐邮邮件服务」）。两者用途不同，不互相推断或混用。

最小可复制声明示例（`mail-a.example` 仅示意，实际值由部署派生）：

```json
{
  "schemaVersion": "1",
  "appId": "app-instance-a",
  "projectId": "who-you",
  "name": "狐邮 Who You",
  "homeUrl": "https://mail-a.example/",
  "iconUrl": "https://mail-a.example/brand/icon/icon-120.png",
  "manifestRevision": 1,
  "oauth": {
    "clientId": "https://mail-a.example/oauth-client",
    "redirectUris": ["https://mail-a.example/auth/callback"]
  },
  "registrationVerification": {
    "endpoint": "https://mail-a.example/mira/verify-registration"
  },
  "services": [{
    "serviceId": "mail",
    "name": "狐邮邮件服务",
    "type": "mcp",
    "protocol": {
      "name": "mcp",
      "version": "2026-07-28",
      "endpoint": "https://mail-a.example/mcp"
    },
    "resource": "https://mail-a.example/mcp",
    "scopes": ["whoyou.read"]
  }]
}
```

图标地址必须是已验证 Origin 下的公开 HTTPS 图片；不得含用户名、密码、fragment 或凭据参数。终端加载图标时不携带 Cloud Session、服务票据、AppSecret 或用户 cookie，只允许同源公开 HTTPS，拒绝不安全目标及重定向，限制图片类型、大小与时限。图片缺失、获取失败或不符合约束时必须使用通用占位，不得回退到跨源地址、推测身份或伪造品牌。[OPS-056 图标合同](https://github.com/uichat-mira/cloud-auth/blob/dev/docs/open-platform-protocol-v1.md#33-声明验证刷新与信任) 已在 cloud-auth dev 合入（`1a7e4e473da64862f8a969dc2ca1f9a348ba8f0a`）；接入细则见[开放平台开发指南](https://github.com/uichat-mira/cloud-auth/blob/dev/docs/open-platform-developer-guide.md)。

### 图标刷新与上线顺序
- 仅新增、替换或移除 `iconUrl` 时保持现有 `manifestRevision` 不变。已有 Owner 在 Mira ID「我的应用」用原 Origin、APP_ID 和当前有效 AppSecret 重新提交登记，Mira ID 重新读取并保存 manifest；既有未撤销的服务授权和应用会话不受图标刷新影响。
- 必须先让生产 Mira ID 上线 OPS-056 合同，再刷新生产登记。旧 Mira ID 会拒绝相同 revision 的图标声明变化；不得通过提高 revision 绕过该门禁，也不得新建 APP_ID 或删除原登记后重新认领；应使用上文原实例登记刷新流程。
- 除顶层 `iconUrl` 外的任何声明变化（应用名、首页、OAuth client/callback、登记验证端点、服务名/protocol/resource/scope/capabilities/toolGovernance 等）仍须递增 `WHOYOU_MANIFEST_REVISION` 并重新授权，不能借图标刷新夹带变更。

## 实例 Owner 查看与轮换 AppSecret（OPS-055）
- APP_ID 稳定不变。AppSecret 是实例管理登记凭据，不是 OAuth client_secret、MCP bearer、用户登录密码或 Owner session key。
- 只有本地 Owner 会话可访问受保护的查看/轮换操作，并且必须再次验证当前 Owner 密码、同源 POST 和 no-store 响应。普通 Mira ID 用户与匿名请求不可见、不可调用。
- 尚未发生实例内轮换时，Owner 可显式查看部署环境提供的初始 `WHOYOU_APP_SECRET`；GET 应用管理页不显示 Secret，响应不进入 URL、cookie、日志或前端持久化。不创建第二份初始明文副本。
- 轮换由服务端生成新的 256 位随机 Secret（43 字符 base64url，符合 V1 16–512 长度约束）。新 Secret 只在轮换成功的本次响应中完整显示一次；页面刷新或之后 GET 不再回显。
- D1 `application_app_secret` 只保存当前版本的加盐单向摘要、版本和轮换时间，不保存明文、可逆副本或旧版本历史。首次轮换后仅该行对应的 Secret 可通过 `POST /mira/verify-registration`；旧部署 Secret 与此前所有轮换 Secret 立即失效。无法读取该状态时验证 fail closed，绝不回退接受 bootstrap Secret。
- 遗失已轮换 Secret 的恢复方式是再次由 Owner 轮换；不提供“找回 Secret”、明文保险箱、多 Secret 并行有效期或双钥 overlap。
- 发布该能力前必须先应用 D1 迁移 `0014_application_app_secret.sql`。若状态表不可读，`/mira/verify-registration` 会 fail closed，不会回退接受 bootstrap Secret。
- 轮换不调用 Cloud Auth 删除、重建或修改 ownership，也不使现有 Mira ID application session、普通用户登录、邮箱连接、服务 grant 或 MCP 凭据失效；它只影响未来再次提交的登记验证。`WHOYOU_APP_SECRET` 继续作为部署 bootstrap binding 保留，生产发布不得移除。

网页采用授权码 + PKCE S256，校验 state、appId、issuer、subject、clientId、expiry；凭据封装于 HttpOnly/Secure/SameSite=Lax 加密 cookie，所有受保护业务操作查询 /v1/oauth/application-session 复核。退出使用 application-session/logout。账号会话不等于 Agent MCP grant；Web 不请求设备短票。 狐邮账户页只确认应用会话身份与应用访问；服务授权可独立撤销，其实际状态由 Mira ID「关联服务」管理。公开实例字段从同一 manifest/instance 派生，「我的应用」管理登记与 ownership；不向浏览器传递登记凭据或新增一键登记协议。

## 邮箱业务与 MCP
Web 邮箱列表、Gmail 连接、解绑及同步复用内部业务服务及真实账号主体。现有同源 POST、provider state/PKCE 单次消费、邮箱所有权、同步 lease 继续生效；Gmail 回调必须持有有效应用会话和密封 flow cookie，不允许裸回调绕过。应用登录不授权 Google，也不提供智能体写/发权限。MCP 的独立业务确认逻辑保留，不以浏览器会话替代。

MCP 2026-07-28 官方 SDK strict handler，拒绝旧 initialize；JWT 校验 EdDSA/JWKS、issuer、app_id、service_id=mail、resource/aud、sub、device_id、iat/nbf/exp、精确声明 whoyou.read。账号以 sub 隔离。旧 named audience、consumer_id、username claim 不再接受。MCP 与下载路由使用同一 verifier；未授权的写/发送不得运行，已签离线票至 exp 自然失效。

实例声明的 `services[].capabilities` 与 `services[].toolGovernance` 只覆盖只读能力；`riskHints: ["sensitive-data-read"]` 是数据属性，不是 scope、同意或执行授权。消费端必须从 Cloud Auth 已认证目录读取并按 `appId + serviceId + resource + manifestRevision` 绑定，缺失/未知声明不得推断为非私密。精确语义与统一只读合同见 [工具授权目录与私密结果声明](tool-authorization-and-private-results.md)。

真实 T3/T4 验证须注明使用的 Cloud Auth/狐邮 SHA 和隔离环境。仅 fixture 验证不能证明跨仓部署。生产未获本卡授权。

## 本地真实纵切（非公网 T4）
在狐邮执行 npm ci 和 npm run build:tests。在已安装依赖并构建 contracts 的 Cloud Auth 独立 checkout 的 apps/api 目录执行：

    pnpm exec tsx /absolute/who-you/tests/ops048-v1-real-issuer.mjs /absolute/cloud-auth

脚本使用真实 Cloud Auth Fastify/SQLite、真实 Worker、真实签名/JWKS 和合成邮箱，传输边界用注入适配器桥接；不替代 Cloud Auth HTTPS DNS/IP 安全传输、公网部署或 Mobile 真机验收。所有密钥运行时生成。
