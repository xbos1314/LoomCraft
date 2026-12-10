# LLM 适配与模型注册

> 覆盖 `src/engine/llm/`、`src/engine/crypto/secret-box.ts` 与 `src/db/platform.ts` 中的模型相关表。
> 目标：所有模型服务商差异被收敛在一个适配器层内，上层（Agent Loop、HTTP handler）只看见标准化流事件。

---

## 1. 数据模型（`platform.db`）

```sql
-- 服务商：API Key 只存密文与掩码
CREATE TABLE IF NOT EXISTS model_providers (
  id TEXT PRIMARY KEY,                        -- deepseek / minimax / openai / anthropic / ollama ...
  label TEXT NOT NULL DEFAULT '',
  protocol TEXT NOT NULL,                      -- openai-completions | anthropic-messages | openai-responses | google-generative-ai | ollama
  base_url TEXT NOT NULL,
  api_key_encrypted TEXT NOT NULL DEFAULT '',  -- v1:<iv_b64>:<tag_b64>:<cipher_b64>
  api_key_mask TEXT NOT NULL DEFAULT '',       -- sk-1••••••abcd，接口只返回这个
  auth_header INTEGER NOT NULL DEFAULT 1,      -- 1=Authorization: Bearer, 0=x-api-key
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  timeout_ms INTEGER NOT NULL DEFAULT 120000,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 模型目录：停用即从所有下拉框与路由中剔除
CREATE TABLE IF NOT EXISTS model_entries (
  full_id TEXT PRIMARY KEY,                    -- <provider_id>/<model_id>
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  name TEXT NOT NULL,
  alias TEXT NOT NULL DEFAULT '',
  reasoning INTEGER NOT NULL DEFAULT 0,
  thinking_default TEXT NOT NULL DEFAULT '',    -- '' = 未指定，跟随会话/平台默认
  input_modalities_json TEXT NOT NULL DEFAULT '["text"]',
  context_window INTEGER NOT NULL DEFAULT 128000,
  max_tokens INTEGER NOT NULL DEFAULT 8192,
  cost_input REAL NOT NULL DEFAULT 0,
  cost_output REAL NOT NULL DEFAULT 0,
  cost_cache_read REAL NOT NULL DEFAULT 0,
  cost_cache_write REAL NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 全局路由与运行配置
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- 关键 key：
--   model.default_primary   -> "deepseek/deepseek-v4-flash"
--   model.default_fallbacks -> ["minimax/MiniMax-M3.1-Flash"]
--   model.thinking_default  -> "medium"
```

### 1.1 密钥加密（`src/engine/crypto/secret-box.ts`）

| 环节 | 实现 |
|---|---|
| 主密钥 | 优先 `LOOMCRAFT_MASTER_KEY`；缺省时 `HKDF-SHA256(LOOMCRAFT_TOKEN_SECRET, salt="loomcraft-secret-box-v1", info="api-key")` 派生 32 字节 |
| 算法 | `aes-256-gcm`，每次加密随机 12 字节 IV |
| 存储格式 | `v1:<iv>:<authTag>:<ciphertext>`（`isEncryptedSecret()` 据此判定是否需要迁移） |
| 出口 | 日志、HTTP 响应、审计一律只出现 `api_key_mask`；`maskSecret()` 是唯一允许的展示途径 |

---

## 2. 标准化协议层（`src/engine/llm/types.ts`）

```ts
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'adaptive';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; dataBase64: string }
  | { type: 'audio'; mimeType: string; dataBase64: string }
  | { type: 'thinking'; thinking: string; signature?: string }
  | { type: 'tool_call'; id: string; name: string; argumentsJson: string }
  | { type: 'tool_result'; toolCallId: string; name: string; content: string; isError?: boolean };

export type LlmStreamEvent =
  | { type: 'thinking_delta'; delta: string }
  | { type: 'thinking_signature'; signature: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call_start'; index: number; id: string; name: string }
  | { type: 'tool_call_delta'; index: number; argumentsDelta: string }
  | { type: 'tool_call_end'; index: number; id: string; name: string; argumentsJson: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  | { type: 'done'; stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'aborted' | 'error'; error?: string };
```

`LlmProviderAdapter` 只有两个必须实现的方法：`stream()` 产出 `LlmStreamEvent`，`probe()` 做连通性探测（供「测试连通性」按钮使用）。

---

## 3. 适配器实现（`src/engine/llm/adapters/`）

| 文件 | 职责 |
|---|---|
| `pi-ai-adapter.ts` | 默认通用适配器，封装 `@mariozechner/pi-ai` 的 `streamSimple` / `stream`，覆盖 `openai-completions`、`anthropic-messages`、`openai-responses`、`google-generative-ai`、`ollama` |
| `adapter-registry.ts` | 协议 → 适配器的注册与解析；按 `provider.id` 可注册优先级更高的直连适配器 |

**硬性约束**：`src/engine/loop/`、`src/engine/session/`、`src/http/model-handlers.ts` 不得直接 `import '@mariozechner/pi-ai'`。所有引用收敛在 `pi-ai-adapter.ts` 一个文件内，替换或升级传输层不影响其他模块。

适配器内部必须处理的三件事：

1. 把 `model_providers` + `model_entries` 的动态配置映射成传输层需要的模型描述对象，**不依赖任何静态内置模型表**。
2. 把 `thinking` 块连同 `signature` 原样透传（Anthropic 与 DeepSeek 都需要回传签名的思维链）。
3. `auth_header = 1` 的 Anthropic 兼容端点（如 DeepSeek 的 Anthropic 端点）要注入 `Authorization: Bearer` 而不是 `x-api-key`。

---

## 4. 路由与主备（`src/engine/llm/router.ts`）

### 4.1 模型解析优先级

给定 `(accountId, agentId, sessionModelOverride, requestModelOverride)`：

1. `requestModelOverride === '__default__'` 或空串**且用户显式切回默认** → 清除会话 `modelOverride`，落到第 3 步。
2. 存在非空 `modelOverride` → 校验该模型 `enabled = 1` 且 `canUserUseModel(accountId, fullId)`。
3. 智能体自身的 `managed_agents.model_ref`（若已配置且启用）。
4. `platform_settings['model.default_primary']`。

第 2 步这一条专门解决"切回默认模型后仍在用旧模型"的问题：`__default__` 必须真的清掉覆盖值，而不是写入一个空模型。

### 4.2 思考强度解析优先级

思考强度是**模型的属性**，只在两处配置，运行时没有第三个入口：

1. 该模型的 `model_entries.thinking_default`（「模型管理」每个模型单独设置）；
2. `platform_settings['model.thinking_default']`（全局默认，初始 `low`）。

`resolveThinkingLevel()` 同时服务回合、模型下拉（`default_thinking_level`）与 trace，保证三者口径一致。没有请求级、会话级、智能体级覆盖：

- **请求级**（`thinking_level` / `thinking_effort`）已移除。WS 层仍会收到这两个字段但直接忽略——同一个模型在同一个会话里忽高忽低，trace 无法解释，成本也无法预估。
- **会话级**已移除。`meta.json` 不再写 `thinkingLevel`，旧文件里的残留字段读时忽略。
- **智能体级**已移除。`managed_agents.thinking_default` 保留列（删列要重建表）但恒写空串，接口静默忽略 `thinking_default` 入参而不是返回 400，否则改动前缓存的页面会存不进去。

兜底是 `low` 而不是 `medium`：部分服务商只认 `low` 不认 `medium`，兜底值必须是兼容面最宽的那个。

非推理模型（`reasoning = 0`）只能运行在 `off`，因此接口层不允许为其保存 `thinking_default`；适配器也不会把档位传给它们（`req.model.reasoning` 为假时整段省略）。

### 4.3 重试与 Fallback

只在**尚未向用户输出任何文本或工具结果之前**触发：

| 情况 | 处理 |
|---|---|
| HTTP `429`、`500/502/503/504`、`ECONNRESET`、`ETIMEDOUT` | 同模型指数退避重试，最多 2 次 |
| 额度不足、`401/403`、模型 `404`、重试耗尽 | 按 `model.default_fallbacks` 顺序切换已启用且用户有权的模型 |
| `AbortSignal` 主动中止 | 立即返回，不重试 |
| 上下文超限 | 交给 Agent Loop 触发一次紧急压缩后再试一次 |
| `400` 参数非法 | 不重试，直接报错 |

每次切换都写日志并向客户端发一条 `agent_activity` 提示（例如"主模型限流，已自动切换至备用模型"），让用户知道结果来自备用模型。

---

## 5. 实现位置

| 能力 | 文件 |
|---|---|
| 加解密与掩码 | `src/engine/crypto/secret-box.ts` |
| 标准类型 | `src/engine/llm/types.ts` |
| 协议适配 | `src/engine/llm/adapters/pi-ai-adapter.ts`、`adapter-registry.ts` |
| 目录查询与默认解析 | `src/engine/llm/model-registry.ts` |
| 调用入口 | `src/engine/llm/router.ts` |
| HTTP 管理接口 | `src/http/model-handlers.ts`（读写 `platform.db`，返回结构与控制台约定一致） |
| 表结构 | `src/db/platform.ts` |

---

## 6. 测试覆盖

| 用例 | 断言重点 |
|---|---|
| `secret-box.test.ts` | 加解密往返一致、篡改密文或 authTag 必报错、缺 `LOOMCRAFT_MASTER_KEY` 时可稳定派生 |
| `adapters.test.ts` | Anthropic 协议完整解析 `thinking` + `signature` + `tool_use` + `usage`；OpenAI Completions 解析 `reasoning_content` + 分片 `tool_calls`；429 与额度不足时切换 Fallback；`abort()` 后 100ms 内停止流 |
| `model-registry.test.ts` | 停用模型不出现在 `GET /agent/models`；`__default__` 清空旧覆盖；RBAC 模型白名单生效 |
| `model-handlers.test.ts` | 管理接口全程走 `platform.db`，响应中不出现明文 Key |
