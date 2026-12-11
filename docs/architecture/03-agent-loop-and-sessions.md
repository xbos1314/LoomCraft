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
    PreparingContext --> Compacting: 预估上下文 > 真实窗口 × 75%
    Compacting --> Step_LLM: 写入压缩检查点 / 仅微压缩瘦身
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

`TurnInput` 携带 `accountId`、`agentId`、`text`、`source`（`chat` / `project` / `document` / `memo` / `system`）、`media[]`、模型与思考级别覆盖，以及 5 个回调：`onStreamDelta`、`onActivity`、`onDeliverMessage`，以及执行轨迹专用的 `onTurnEvent`（`start` / `end`）与 `onToolEvent`（单工具 `started` / `finished`）。**入口层不直接碰模型和工具**，只往这些回调里填传输逻辑。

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
- `source === 'project'` 的派发按**会话**判定，而不是按智能体：新建会话永远可派发（它不与任何在跑的任务共享上下文），只有复用已有会话时才在该会话忙碌时拒绝（409 / `4091`）。agent 级活动（没有 `session_id` 的信号）只作概览用途，不参与派发拦截。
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

### 2.3 自动上下文压缩（`src/engine/session/compactor.ts`、`summarizer.ts`）

压缩是**全自动**的：没有手动 `/compact` 入口，也没有"立即压缩"按钮。分两层，职责不重叠：

| 层 | 触发 | 代价 | 是否改写日志 |
|---|---|---|---|
| 微压缩（Micro-Compaction） | 每步组装 prompt 时 | 纯本地计算，0 次网络 | **否**，只影响发往模型的消息 |
| 影子压缩（Shadow Compaction） | 估算 > 真实窗口 × 0.75 | 1 次摘要 LLM 调用（失败可降级） | 否，只追加 `compaction_checkpoint` |

**真实窗口只解析一次**：Turn 启动时用 `resolveContextWindow({ accountId, agentId, override })`（`src/engine/llm/model-registry.ts`）取当前生效模型（请求覆盖 → 智能体 `model_ref` → 平台默认）的 `contextWindow`，缓存在 Turn 内；`buildContext()` 与 `compactor.compact()` 用的是**同一个值**。路由 failover 到备用模型后，下一步会按新模型重新解析。因此 32K 模型在 ~24K 就压缩，200K 模型在 150K 才压缩——绝不再用硬编码的 128000。

**微压缩三件事**（`microCompactMessages()` / `foldLargeToolResults()`）：

1. **`thinking` 块缩短而非删除**：已结束 Turn 的 `assistant_step`，以及当前 Turn 里除**最近 2 步**以外的步骤，`thinking` 文本被替换为 `[历史思考已省略，原文 N 字符]`。**block 本身保留**：部分服务商（如 DeepSeek thinking 模式）会校验回放的 `thinking` part 是否存在，整块删除会直接 400（`The content[].thinking in the thinking mode must be passed back to the API`）；带 `signature` 的签名思考属于服务商校验内容，一律原样回放、不缩短。若某步缩短后为空，整条消息一并丢弃（它没有 `tool_call`，不影响配对）。
2. **旧步骤大 `tool_result` 折叠**：prompt 估算超过预算时，保留最近 5 个 `tool_result` 原文，其余超过 1500 字符的替换为占位提示（保留 `toolName`、成功/失败、前 400 字符、原始长度与"重新调用 / 分段读取"指引）。**只重写 part 的 content 字符串，绝不删除 `tool_result` 消息本身**，`tool_call` / `tool_result` 配对永远完整。这条专门兜住"单个 Turn 连跑 15–30 步文件读写、没有 Turn 边界可切"的场景，也同样作用于 Shadow Compaction 之后仍然超预算的保留窗口。
3. **早期图片降级**：超过最近 2 轮之前的 `user_message` 里的 base64 `image` part 替换为 `[历史图片附件，已省略二进制内容]`。

**影子压缩流程**：

1. 从最后一个 `compaction_checkpoint` 之后读事件，检查点摘要作为首条上下文注入。
2. Token 估算：中文约 1.5 字符/token、英文与代码约 3.8 字符/token，再加 20% 余量，估算对象是**微压缩之后**真正要发出去的消息。
3. 触发：`总估算（含 system prompt）> contextWindow × 0.75`（`thresholdRatio` 可调）。
4. 按 **Turn 边界**切割，保留最近 K 轮（默认 3）完整 Turn，保证 `tool_call` / `tool_result` 不被拆散；更早历史交给摘要器。
5. 摘要器是**真实的 LLM 调用**（`createLlmSummarizer()`，`src/engine/session/summarizer.ts`）：复用同一个 `router.streamWithFallback`（同样的 RBAC、重试与 failover）、`systemPrompt: instructions || SUMMARY_INSTRUCTIONS`、`tools: []`、`thinkingLevel: 'off'`（若服务商拒绝关闭思考——如 MiniMax M3.x 要求 adaptive thinking——自动改以 `adaptive` 重试并把输出预算提到 4096，并按 account/agent/model 记住该能力，后续直接走 thinking 版本）、`maxTokens: 2048`、30s 独立超时并联动 Turn 的 `AbortSignal`。待压缩历史先序列化成"用户 / 助手 / 工具"纯文本，图片与大块工具输出只写描述（`[图片附件 image/png，约 N KB，二进制已省略]`、结果保留首段 + 尾段 + "中段已省略"），超预算时丢**最早**的条目并显式标注；整段文本经 `redactSecrets()` 后才发送。
6. 摘要文本在进入 prompt 与写入日志之前再经一次 `redactSecrets()`（`CompactParams.redact`），随后作为 `compaction_checkpoint` 追加。
7. **失败绝不中断 Turn**：摘要调用抛错、超时或返回空文本时，退回 `buildDeterministicSummary()` —— 高信息密度的本地确定性摘要：抽取 `app_id` / `document_id` / `memo_id` / 文件路径等关键标识，再按"最近优先"保留若干条对话要点，而不是粗暴截取最早的 4000 字。
8. 若切割后仍超预算（例如最近一轮本身就很大），对保留窗口再做一次旧 `tool_result` 折叠。
9. **没有可切的 Turn 边界时不做摘要**：检查点之后只剩当前 Turn（`cutIndex <= 0`）时直接返回 `compacted: false`，只做微压缩。绝不拿"上一份检查点摘要"再喂一次摘要器——那既没有新信息，又会导致摘要套摘要并把已有细节逐层截断（真实会话中曾因此每步重复压缩、连写 3 个检查点）。

**只读观测**（不参与任何决策）：

- `GET /api/sessions/:id/context?agent_id=…&model=…`：返回 `{ estimated_tokens, context_window, usage_ratio, threshold_ratio, checkpoint_count, last_compacted_at }`；`requireAuth` + 智能体 RBAC + 会话归属三重隔离，读到他人会话返回 404。
- WS 纯增量帧（旧客户端直接忽略）：
  - `context_usage`：`{ agent_id, session_id, estimated_tokens, context_window, usage_ratio }`，每步组装上下文后推送；
  - `session_compacted`：`{ agent_id, session_id, before_tokens, after_tokens, summary_preview }`，压缩落地后推送。
- Web 控制台把它渲染成输入框上方的只读徽章（`38K / 128K · 30%`，< 70% 中性色、70–85% 琥珀色、≥ 85% 红色），收到 `session_compacted` 时弹一条 `上下文已自动压缩：98K → 18K` 的轻提示，**不提供任何手动压缩控件**。

### 2.4 执行轨迹（思考 / 工具调用 / 文件读写）

模型实际看到的上下文只存在于 JSONL；但用户在气泡里要看到的是"想了什么、动了哪些文件、改了什么"。这条展示链路刻意与日志解耦：

| 环节 | 实现 | 要点 |
|---|---|---|
| 语义归一化 | `src/engine/loop/trace-presenter.ts` | 纯函数模块：`presentToolCallStart()` / `presentToolCallResult()` 把每个工具的入参出参映射成 `ToolCallPresentation`（`category` / `title` / `target` / `files[]` / `edit_file` 的 `diff` / `argsPreview` / `resultSummary` / `resultPreview`）。工具高度聚合（如 `loomcraft_miniprogram` 一个工具挂十余个 `action`），因此归一化必须收口在服务端，前端与小程序端只负责渲染 |
| 脱敏与路径剥离 | 同上（强制） | 所有展示字段与 `thinking` 都过 `redactSecrets()`（复用 `src/engine/tools/pipeline.ts`），再把 `resolveLoomCraftDataDir()` / `os.homedir()` 前缀改写成逻辑相对路径（`mp_abc/app/src/App.vue` → `app/src/App.vue`，上传件只留文件名）。`admin_exec` 保留命令原文但仍脱敏 |
| 体积预算 | `compactTraceForStorage()` | 单条 `trace_json` ≤ 64 KB（UTF-8）。逐级裁剪：详情预览 → 1200/600 字思考窗 → 丢预览与 Diff → 丢 Diff → 只留骨架；任何一级都**完整保留 step / 工具 title / category / target / status / durationMs / files[]**，并标记 `truncated: true` |
| 实时事件 | `AgentLoop` → `TurnInput` 回调 | `onTurnEvent`（`turn_start` / `turn_end`）、`onStreamDelta`（新增可选 `step`）、`onToolEvent`（单工具 `started` / `finished`）。`executeToolCalls()` 的 `runOne` 在执行**前**先产出 presentation，因此运行中就能显示"正在编辑 app/src/App.vue" |
| 运行中快照 | `src/engine/loop/live-trace-store.ts` | 内存 `LiveTurnSnapshot`，key = `(accountId, agentId, sessionId)`，供 `GET /api/sessions/:id/live-trace` 在刷新/切会话时恢复进度。单步思考缓存 ≤ 32 KB、正文 ≤ 64 KB；`turn_end` 后 2 秒清理，避免内存泄漏 |
| 落库与下发 | `src/agent/outbound-delivery.ts`、`src/agent/trace-broadcaster.ts` | 最终 `DeliveredMessage` 带 `turnId` + `compactTraceForStorage()` 后的 `trace`，写入 `messages.db` 的 `turn_id` / `trace_json`，并随 `message` 帧下发。**纯附件回复**（`text` 为空只有附件）把轨迹挂到第一条附件消息上，保证轨迹永不丢失 |
| 前端渲染 | `web/src/components/ExecutionTracePanel.vue` | 独立组件同时服务"进行中流式卡片"和"历史气泡"，视觉与交互 100% 一致；思考/工具/代码/Diff/输出一律文本插值，**零 `v-html`** |

两条必须守住的性质：

1. **纯增量契约**：新增 WS 帧与 `messages.db` 列都不改既有字段语义，旧版 `loomcraft-ui` 与旧消息记录照常工作。
2. **诚实反映失败**：`isError` 会同时驱动卡片状态、`summary.errorCount` 与"含 N 次失败"徽章；`max_tokens` / 中止等异常状态的轨迹同样落库，不伪装成成功。

思考耗尽自救重试（`isThinkingExhausted`）期间：实时流照常推送（用户看到"正在降级重试"，不会以为卡死），但**被丢弃那一步的废思考不写入 `traceSteps`**，持久化轨迹只保留恢复后的成功步。

### 2.5 派发与跳转契约（任务派发 → 工坊接管）

任何"在别处发起任务、跳转到工坊继续"的入口，都必须满足同一条契约，否则用户会落到无关会话：

1. 服务端在**派发时**就确定会话，并在响应体返回 `session_id`。
   - `POST /api/projects`（`mode: 'ai'`）：`session_id` 为 `__new__` 或省略时 `createSession()` 新建；显式 id 则复用并继承上下文。
   - `POST /api/miniprogram/:appId/revise`：返回本次优化实际写入的会话。
   - `POST /api/projects/:appId/remix`（做同款）：**始终新建一条独立会话**，复刻项目的改造需求不会混进智能体上一次的对话。
   - 新建的会话一律用**项目名**作 `titleSource: 'manual'` 标题；留空会在会话列表里显示成「未命名」。
2. 前端拿到响应后用 `sessionId` 走 `open-studio` → `StudioView.initialSessionId`，工坊据此 `enterSession(id)` 精准接管。
3. 前端在等待期间显示提交中遮罩（`web/src/components/DispatchOverlay.vue`），从"点击提交"到"跳转完成"之间不允许再点第二次。
4. `loomcraft:lastSession:<agentId>`（`web/src/utils/session-storage.ts`）只是**兜底**：仅在没有显式 `sessionId` 时用于恢复"上次看的那条会话"。它不可作为派发跳转的唯一依据——新会话可能尚未进入会话列表索引。
5. **会话 id 必须一路传到落库**。`runSurfaceTurn` 在回合开始前把 `sessionId` 解析成一个具体 id，引擎、`deliverOutboundMessage`、`typing_*` 与轨迹帧全部共用它。任何一环拿到空 id，回复都会以 `session_id = NULL` 写入 `messages`——实时流可能还在，但刷新后这条回复会从转录里消失（`queryMessages` 永远匹配不到 NULL 行）。派发方漏传 `sessionId` 时，引擎会退回智能体的「当前活跃会话」，造成串台 + 孤儿回复。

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
| 执行轨迹语义化与裁剪 | `src/engine/loop/trace-presenter.ts` |
| 运行中轨迹快照 | `src/engine/loop/live-trace-store.ts` |
| 轨迹帧转发 | `src/agent/trace-broadcaster.ts`、`src/agent/outbound-delivery.ts` |
| 轨迹面板 UI | `web/src/components/ExecutionTracePanel.vue` |
| 并发与中断 | `src/engine/loop/inbox-manager.ts` |
| 事件与存储 | `src/engine/session/events.ts`、`session-store.ts` |
| 压缩 | `src/engine/session/compactor.ts` |
| 压缩摘要器（真实 LLM 调用） | `src/engine/session/summarizer.ts` |
| 上下文窗口解析 | `src/engine/llm/model-registry.ts`（`resolveContextWindow()`） |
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
| 真实窗口触发 | 同一份 ~25K token 历史：32K 模型触发压缩、128K 模型不触发（证明触发值是模型真实窗口的 75%，不是硬编码 128000） |
| 微压缩 | 旧 Turn 与当前 Turn 早期步骤的 `thinking` 被缩短为占位（block 仍在、签名思考不动）；单 Turn 15 步大 `tool_result` 折叠后仍保留全部 15 个 `tool_result`（配对完整）；最近 2 轮之前的 base64 图片降级为占位文本 |
| 重复压缩 | 检查点之后只剩当前 Turn 时 `compact()` 直接返回 `compacted: false`，不调用摘要器、不新增检查点 |
| 摘要失败回退 | 摘要器抛错时 Turn 仍 `completed`，检查点摘要是本地确定性摘要且保留 `app_id` / 文件路径，不是前 4000 字截断 |
| 摘要脱敏 | `sk-…` 与 `LOOMCRAFT_TOKEN_SECRET` 值既不出现在序列化输入，也不出现在落盘摘要 |
| 上下文帧 | 每次组装上下文推送 `context_usage`（窗口为真实值），压缩后推送 `session_compacted` 且 `after < before` |
| 上下文接口 | `GET /api/sessions/:id/context` 返回结构与阈值正确；跨账号 / 未知会话 404，越权智能体 403 |
| 循环检测 | 连续相同工具调用触发引导提示，不无限空转 |
| 执行轨迹事件 | `onTurnEvent` 首尾各一次；`onStreamDelta.step` 归步正确；每个 `tool_call_started` 恰好对应一个 `tool_call_finished`，最终 `deliverable.trace` 的步/工具/文件统计与执行一致 |
| 纯聊天无轨迹 | 无思考、无工具的简单问答 `deliverable.trace === undefined`，不产生存储与渲染负担 |
| 思考耗尽重试 | 实时流仍推送到 UI，但被丢弃步骤的废思考不落库，`trace.steps` 仅保留成功步 |
| 轨迹预算 | 构造 > 64 KB 轨迹，`compactTraceForStorage()` 输出 ≤ 64 KB 且 `truncated: true`，step / 工具 / `files[]` 索引完整保留 |
| 轨迹安全 | `sk-…` 与 `LOOMCRAFT_TOKEN_SECRET` 值不出现在 presentation；宿主机数据目录与 home 前缀被剥离 |
| 轨迹持久化 | `turn_id` / `trace_json` 往返一致；旧消息（无轨迹）读取不报错 |
| 轨迹隔离 | 账号 B 即便拥有自己的智能体，读账号 A 的会话 `live-trace` 也返回 404；快照按三元组隔离 |
| 派发会话钉死 | `runSurfaceTurn` 未拿到 `sessionId` 时先 `resolveSession` 定死具体 id，该 id 同时用于 `runTurn`、投递、`typing_*` 与活动广播；显式 id 不被重新解析 |
| 派发透传 | `dispatchMiniprogramCreate/Edit/ContextToAgent` 三种派发都把 `sessionId` 传给 `runSurfaceTurn`，且 project 回合按 `app_id` 串行 |
| 复刻会话命名 | 复刻（含无 prompt 的上下文分支）新建的会话标题等于新项目名、`project_id` 等于新 appId，入站交接消息 `sessionId` 与会话一致 |
