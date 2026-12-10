# Agent Loop 与会话运行时

> 覆盖 `src/engine/loop/`、`src/engine/session/`、`src/engine/context/`、`src/engine/memory/` 与 `src/engine/loom-agent-engine.ts`。
> 目标：一个 Turn 的执行过程可观测、可中断、可回放，且长会话不会撑爆上下文窗口。

---

## 1. Turn / Step 状态机

一次用户请求是一个 **Turn**，Turn 内每一次"模型思考 + 工具执行"是一个 **Step**。三者关系是：Session Inbox → Turn → Step。

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Claiming: 新消息入队 Inbox
    Claiming --> PreparingContext: 占会话互斥锁 + 建 AbortController
    PreparingContext --> Compacting: 预估上下文 > 75% 窗口
    Compacting --> Step_LLM: 写入压缩检查点
    PreparingContext --> Step_LLM: 上下文充足
    Step_LLM --> Step_Tools: 返回 tool_use 且 step < maxSteps
    Step_LLM --> Finalizing: 返回 end_turn / max_tokens
    Step_Tools --> Step_LLM: 工具结果追加后继续
    Step_LLM --> Aborted: 收到 stop_agent 或超时
    Step_Tools --> Aborted: 收到 stop_agent
    Step_LLM --> Failed: 不可恢复错误
    Finalizing --> Idle: 落盘 JSONL + 推送最终消息 + 释放锁
    Aborted --> Idle: 写 aborted 事件 + 释放锁
    Failed --> Idle: 写 error 事件 + 推送友好错误 + 释放锁
```

### 1.1 顶层接口（`src/engine/types.ts`）

所有入口（WebSocket、HTTP、三个业务调度器）只依赖这一个接口：

```ts
export interface AgentEngine {
  runTurn(input: TurnInput): Promise<TurnResult>;
  abortTurn(accountId: string, agentId: string): boolean;
  isBusy(accountId: string, agentId: string): boolean;
  resetSession(accountId: string, agentId: string): Promise<void>;
  getSessionPreference(accountId: string, agentId: string): Promise<{ model: string; thinkingLevel: string }>;
  setSessionPreference(accountId: string, agentId: string, pref: { model?: string; thinkingLevel?: string }): Promise<void>;
}
```

`TurnInput` 携带 `accountId`、`agentId`、`text`、`source`（`chat` / `project` / `document` / `memo` / `system`）、`media[]`、模型与思考级别覆盖，以及三个回调：`onStreamDelta`、`onActivity`、`onDeliverMessage`。**入口层不直接碰模型和工具**，只往这三个回调里填传输逻辑。

### 1.2 Step 循环细则（`src/engine/loop/agent-loop.ts`）

| 机制 | 规则 |
|---|---|
| 最大步数 | 默认 40（`LOOMCRAFT_MAX_AGENT_STEPS`） |
| Turn 超时 | 默认 15 分钟（`LOOMCRAFT_TURN_TIMEOUT_MS`） |
| 循环检测 | 连续 3 次相同 `(toolName, canonicalArgsJson)` 且返回同样错误 → 注入一条系统提示引导换思路或如实汇报 |
| 并行工具 | 同一步内多个独立 `tool_call` 并发执行（默认并发 4，`LOOMCRAFT_TOOL_CONCURRENCY`）；`build` / `create` 等标了 `concurrency: 'serial'` 的工具串行加锁 |
| 结果截断 | 单个工具返回超过 32 KB 时保留头尾、标注总字节数并提示改用行范围读取 |
| 活动广播 | 思考 → `thinking`；调工具 → `tool`（带工具名）；输出文本 → `answering`；结束 → `succeeded` / `failed` / `idle` |

### 1.3 Inbox 与并发

- 每个 `(accountId, agentId)` 一个 `SessionRuntimeState`：互斥锁 + `AbortController` 注册表。
- `source === 'project'` 的创建请求保持忙碌即拒绝（`isBusy()` → 409），避免同一智能体并发生成两个项目。
- 普通聊天在忙碌时按配置返回忙碌提示或排入 Inbox。
- `stop_agent` 直接触发 `abort()`，正在跑的 LLM 流与工具执行一起中断。

---

## 2. Event-Sourced 会话存储

**关键设计**：模型真实看到的上下文（JSONL 事件日志）与前端展示用的消息表（`messages.db`）是两套东西。前者决定模型行为，后者决定界面渲染。

### 2.1 存储布局

```
<DATA_DIR>/sessions/<accountId>/<agentId>/
  meta.json                  # activeSessionId、modelOverride、thinkingLevel、token 累计、时间戳
  <sessionId>.v1.jsonl       # 追加写事件日志，每行一个 JSON，永不就地改写
```

`/new`（`DELETE /messages?agent_id=...`）**不删除**旧日志：生成新 `sessionId` 写回 `meta.json`，旧文件留在原地便于排障。

### 2.2 事件类型（`src/engine/session/events.ts`）

```ts
export type SessionEvent =
  | { type: 'session_start'; id: string; accountId: string; agentId: string; ts: number }
  | { type: 'turn_start'; turnId: string; source: string; model: string; thinkingLevel: string; ts: number }
  | { type: 'user_message'; turnId: string; content: ContentPart[]; ts: number }
  | { type: 'assistant_step'; turnId: string; step: number; content: ContentPart[]; stopReason: string; usage?: TokenUsage; ts: number }
  | { type: 'tool_result'; turnId: string; step: number; toolCallId: string; toolName: string; content: string; isError: boolean; durationMs: number; ts: number }
  | { type: 'compaction_checkpoint'; summary: string; coveredUntilLine: number; estimatedTokens: number; ts: number }
  | { type: 'turn_end'; turnId: string; status: TurnResult['status']; error?: string; ts: number };
```

日志是"真相"，任何排障都以它为准：一次完整 Turn 应该能读到 `turn_start → user_message → assistant_step → tool_result* → assistant_step → turn_end` 的闭合序列。

### 2.3 Shadow Compaction（`src/engine/session/compactor.ts`）

构造 `messages[]` 时按以下步骤处理：

1. 从最后一个 `compaction_checkpoint` 之后开始读事件，检查点摘要作为首条上下文注入。
2. Token 估算：中文约 1.5 字符/token、英文与代码约 3.8 字符/token，再加 20% 余量，并用上一步真实 `usage.inputTokens` 动态校准。
3. 触发条件：估算值超过 `contextWindow × 0.75`（`thresholdRatio` 可调），或服务商返回 `context_length_exceeded`。
4. 压缩时保留最近 K 轮完整 Turn（保证 `tool_call` 与 `tool_result` 不被拆散），把更早历史交给当前或轻量摘要模型生成结构化摘要，**强制保留**：正在开发的 `app_id` / `document_id` / `memo_id` 及其状态、用户已确认的约束、已改动的关键文件路径、未完成事项。
5. 追加一条 `compaction_checkpoint` 事件，原始行保持完整可追溯。

---

## 3. Context Builder（`src/engine/context/prompt-builder.ts`）

每步按固定顺序组装 System Prompt。顺序稳定是有意的：Anthropic 与 DeepSeek 的 prompt caching 依赖前缀不变，可显著降低成本。

1. **运行时与安全基础**：当前时间、只读的 `accountId` / `agentId` 声明、当前工作区绝对路径（声明为"以本路径为准"）、工具调用规范。
2. **身份与人设**：读取 `workspaces/<agentId>/` 下的 `IDENTITY.md`、`SOUL.md`、`AGENTS.md`。
3. **可用 skills 摘要**：启动时扫描 `skills/*/SKILL.md` 的 YAML Frontmatter（`name`、`description`），只注入精简列表；智能体需要细节时用 `read_skill(name)` 拉全文，避免每轮都塞进六份长文档。
4. **长期记忆摘要**：`MEMORY.md`，注入时截断 8 KB。

---

## 4. 记忆（`src/engine/memory/memory-store.ts`）

| 项 | 实现 |
|---|---|
| 归属 | 每个智能体独占 `workspaces/<agentId>/MEMORY.md` 与 `memory/YYYY-MM-DD.md` |
| 索引 | `platform.db` 的 `memory_chunks (agent_id, file_path, chunk_index, content, mtime_ms)` 轻量倒排/全文索引 |
| 工具 | `memory_search(query, limit?)` 返回相关片段（带文件名与行号）；`memory_get(file_path, start_line?, end_line?)` 只读本工作区；`memory_append(note)` 追加到当日流水 |
| 边界 | 三个工具都只能触达本智能体工作区，越界直接拒绝 |
| 扩展位 | 预留可选 `EmbeddingProvider`；未配置时 100% 零依赖可用 |

---

## 5. 实现位置

| 能力 | 文件 |
|---|---|
| 引擎单例与实现 | `src/engine/loom-agent-engine.ts`、`src/engine/runtime-registry.ts` |
| 启动编排 | `src/engine/bootstrap.ts` |
| 状态机 | `src/engine/loop/agent-loop.ts` |
| 并发与中断 | `src/engine/loop/inbox-manager.ts` |
| 事件与存储 | `src/engine/session/events.ts`、`session-store.ts` |
| 压缩 | `src/engine/session/compactor.ts` |
| Prompt 与 skills | `src/engine/context/prompt-builder.ts`、`skills-loader.ts` |
| 记忆 | `src/engine/memory/memory-store.ts` |

---

## 6. 测试覆盖

| 用例 | 断言重点 |
|---|---|
| 多轮工具闭环 | Mock 模型在 Step 1 发起 2 个并行 `tool_call`，Step 2 输出最终回复；JSONL 完整记录 `turn_start → user_message → assistant_step → tool_result ×2 → assistant_step → turn_end` |
| 实时中断 | 流式输出或慢工具执行期间 `abortTurn()`，Turn 立即退出并释放会话锁 |
| 重置与偏好 | `resetSession()` 后旧 JSONL 归档、上下文清零；`setSessionPreference({ model: '__default__' })` 真正清除旧覆盖 |
| Shadow Compaction | 构造超长历史触发压缩，生成 `compaction_checkpoint` 且 `tool_call` / `tool_result` 配对合法 |
| 循环检测 | 连续相同工具调用触发引导提示，不无限空转 |
