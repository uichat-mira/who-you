# 狐邮 MCP 工具授权目录与私密结果声明（MOB-112）

本文是狐邮服务端对 **MCP 工具可见性、执行授权与私密结果声明** 的当前合同。它描述当前候选服务端合同与必须验证的行为；不修改 Mobile、Desktop 或 Cloud Auth，也不新增 MCP RPC 或私有 wire 字段。

关联实现：

- `src/mcp/service-capabilities.ts`：按凭据 scope 生成工具/能力视图。
- `src/mcp/tool-registrar.ts`：只注册当前凭据可见的工具；不可见工具被 `disable()`。
- `src/mcp/server.ts`：每个请求按已验证 principal 构建独立 McpServer。
- `src/application/instance.ts`：实例声明中的 `capabilities` 与 `toolGovernance`。
- `docs/engineering/cloud-mcp-service-capabilities-v1.md`：OPS-046 能力 Resource 格式。

## 1. 当前可信凭据的事实

狐邮 `/mcp` 只接受 Mira ID 应用实例 V1 凭据。验签后实际可用的 principal 事实为：

| claim | 当前语义 |
| --- | --- |
| `iss` | 固定 `mira:cloud-auth` |
| `sub` | Mira 账号 ID；狐邮账号隔离的唯一依据 |
| `device_id` | 发起签发的设备；不区分客户端产品 |
| `aud` / `resource` | 部署自己的精确 `/mcp` HTTPS URI |
| `app_id` | 部署实例 ID；同一实例的所有消费者相同 |
| `service_id` | 固定 `mail` |
| `scope` | 实例声明快照中的 scope；当前只有 `whoyou.read` |
| `iat` / `nbf` / `exp` | 短时票据；V1 verifier 要求 ≤ 600 秒 |

`src/mcp/auth.ts` 拒绝未知 claim，并要求 scope 精确为 `["whoyou.read"]`。因此：

- 当前 V1 凭据**不携带消费者/客户端身份**（没有 `consumer_id`，`app_id` 也不是客户端 ID）。
- 当前 V1 凭据**不能执行需要 `whoyou.mail.write` 的工具**；该 scope 既未由本实例声明签发，也被 verifier 拒绝。
- 2026-11-29 维护者裁决：`whoyou.read` 只授权真实只读能力。历史 send/export 仅要求 read 的缺口已在本次候选修正；非只读工具必须同时要求现有 `whoyou.mail.write`，发信还须独立 draft 确认凭据。

这些事实决定了服务端只能按**已验证 scope** 决定目录，不能猜测 Mobile/Desktop 或信任客户端自报身份。

## 2. 工具可见性与执行授权

对每个已注册工具，能力声明给出 `access`、`requiredScopes`、`confirmation`。服务端使用与 `tools/list` 相同的已验证 scope 计算可见集合：

```text
visible(tool) = every(requiredScopes(tool) ⊆ verified scopes)
```

- `tools/list` 只返回 `visible` 的工具；`mira://service/who-you/capabilities` Resource 同时过滤，且每个 `capabilities[].tools` 都必须是当前 `tools/list` 中真实存在的工具。
- 不可见工具仍保留 handler 注册，但在 `tools/list` 前被 `disable()`；直接 `tools/call` 在进入 handler 前以协议错误拒绝，不会产生副作用。
- 可见工具的执行仍由 handler 自己的 scope、确认凭据、账号隔离、参数 Schema 和业务限制决定；目录只是同一授权的发现视图，不是第二套权限。
- 服务端不因为工具出现在目录中而授予权限，也不因为工具未出现而改变 handler 的业务错误语义。

当前矩阵：

| 凭据 | 可见能力/工具 |
| --- | --- |
| `whoyou.read` | 身份、邮箱/身份读取、邮件读取、草稿读取、工作契约读取；共 11 个工具 |
| `whoyou.read` + `whoyou.mail.write` | 上述全部 + 邮箱创建/连接/解绑/同步、邮件 flag、草稿写/丢弃、发信（仍需 draft 确认凭据）、导出、工作契约写、永久删除、邮箱清空；共 30 个工具（仅隔离测试已有 write 权限；V1 当前不签发） |

`whoyou_mail_export` 会创建导出记录及签名链接，属于非只读；`whoyou_mail_send` 会产生外部副作用。两者的目录和 handler 都要求 `whoyou.mail.write`，后者仍需有效的单次 draft 确认。当前 V1 只签发 `whoyou.read`，因此这两项与其他非只读工具均不可见、不可执行。该收紧适用于所有消费者，不新增 scope 或改变 Mira ID 签发合同。

### 2.1 客户端验收 fixture

服务端契约测试必须覆盖：

1. read-only 凭据的 `tools/list` 恰好是上表 11 个真实只读工具；capability Resource 的 tools 并集与 `tools/list` 完全一致。
2. read+write 凭据的 `tools/list` 恰好是 30 个工具；capability Resource 含 write/send/destructive 能力。
3. read-only 凭据直接调用写、发信（即使持有有效确认凭据）、导出工具以协议错误（工具不可见/`disabled`）拒绝，且数据库/提供商无副作用。
4. 错误账号、错误实例、错误 `resource`、过期/伪造凭据在目录前被拒绝，不泄露工具或身份。
5. 同一错误/缺失 scope 不会把工具从“不可执行”误报为可执行。

## 3. 私密结果声明

### 3.1 机制

私密结果分类使用**既有 Mira 应用实例声明层**，不新增 MCP 字段、不修改 `mira.service-capabilities/v1`、不把 `readOnlyHint` 当隐私授权。

实例公开声明：

```http
GET https://<deployment>/.well-known/mira-application
```

其中每个只读服务能力在 `services[].capabilities[]` 声明 `id`、`title`、`toolRefs`；`services[].toolGovernance[]` 为这些工具声明：

```json
{ "toolRef": "whoyou_mail_search", "riskHints": ["sensitive-data-read"] }
```

当前 `src/application/instance.ts` 对 `access === "read"` 且 `requiredScopes` 仅为 `whoyou.read` 的能力生成该声明（当前 11 个只读工具）。这是保守的“可能含私密数据”声明，不是对每个工具结果逐字分类，也不表示这些工具已获准执行。

### 3.2 可信来源与身份绑定

消费者不得直接把匿名 HTTP 抓取结果当作授权或分类依据。可信路径是：

1. 应用实例通过 Cloud Auth 登记时，Cloud Auth 从已验证的 HTTPS origin 获取并严格校验该 manifest。
2. Cloud Auth 在已认证的 `GET /v1/application-services` 目录中返回声明的快照，并附带 `appId`、`serviceId`、`resource`、`revision`、`manifestRevision`、`capabilities`、`toolGovernance`。
3. 消费端把声明绑定到目录条目中的 `appId + serviceId + resource`（以及本机可信实例身份），而不是工具名、服务显示名或模型文本。
4. `toolRef` 只有在同一凭据的真实 `tools/list` 中存在且能力 scope 已授予时才可用；否则视为过期/不一致引用并忽略。

`riskHints` 是**数据属性**，不是同意、不是 scope、不是执行授权，也不能自动触发或替代用户批准。消费端仍须在真实调用前检查自己的披露/接收方策略。

### 3.3 版本、缺失与未知处理

- 公开声明 `schemaVersion` 当前为 `"1"`，`manifestRevision` 为正整数；声明内容变化时由运维递增 revision。
- 目录中的 `manifestRevision` 与消费者缓存不一致时，丢弃旧分类和旧绑定，重新读取目录；不得把旧 revision 的分类套到新工具上。
- `toolGovernance` 缺失、为空或没有匹配条目：视为“未声明”，不得推断为非私密，也不得自动放行已知私密类别；消费端保留自身已有的 fail-closed 披露边界。
- 未知 `riskHints` 值：按 Cloud Auth 合同仅作诊断，不获得语义、不降低本地安全策略。
- 不支持的 `schemaVersion` 或结构：忽略该声明，不猜测分类；不得因此把已声明的私密工具当作普通结果返回。

### 3.4 客户端消费 fixture

消费端合同测试至少应证明：

1. 同名工具/同名服务不能把声明绑定到另一个实例；身份不匹配时分类失效。
2. 声明中的 `toolRef` 不在真实 `tools/list` 中时不产生分类，也不产生可调用工具。
3. `sensitive-data-read` 命中时，结果披露审批绑定可信服务身份、canonical 工具、实际参数、调用 ID 和接收方；无审批时不自动同意。
4. `toolGovernance` 缺失/未知 revision/未知 schema 时，不把私密结果当普通结果返回，且不扩大工具准入。
5. 分类本身不改变工具可见性、scope 或确认要求。

## 4. 统一只读合同与迁移

维护者于 2026-11-29 明确：Mira ID 拥有账号授权、凭据签发与撤权；狐邮声明并按已验证权限提供工具；Mobile/Desktop/其他消费端遵循同一合同。历史 #337 的 search/message_get 两项是首轮联调验收范围，不再是永久业务白名单。无客户端专属 scope、独立 app 或新授权体系。当前 `whoyou.read` 对应上表真实只读集合；任何数据外传仍须相应披露许可。

MOB-113 在服务端候选经验证、实际部署版本及可信目录声明一致后，删除客户端业务白名单，通用消费 `tools/list` 与已验证 `toolGovernance`；旧环境或不一致声明不得静默放开。真实设备与跨仓验证由 MOB-111 负责。当前服务端不启用非只读权限，不改变 Mira ID、现有网页业务授权或 MCP wire。

## 5. 验证边界

返工候选须通过 `bash scripts/check.sh` 验证：

- T1/T2：能力 schema、可见工具矩阵（read 11 / read+write 30）、capability Resource 与 `tools/list` 一致、无账号/凭据泄漏。
- T3：真实 `@modelcontextprotocol/client` + Miniflare/workerd 对 read-only 与 read+write 两种凭据执行 `tools/list`、`resources/read`、允许工具调用、不可见工具拒绝与无副作用断言。
- 真实 Cloud Auth 签发、真实邮箱、真实部署、Mobile 真机联调不在本卡；由 MOB-111 独立负责。
