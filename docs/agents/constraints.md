# 项目约束

原 `.cursor/rules/*.mdc`，Cursor 停用后迁移到这里。改产品方向时改这里，不要在别处另写一份。

## 产品定位

Chatless 是面向重视本地隐私、模型自由与实用自动化用户的轻量桌面 AI 工作台。它连接云端
和本地模型，通过可选能力处理知识、文档、文件及少量代码任务，但不替代 IDE 或专业编码
Agent。

**身份（必须强化）**

- 本地优先、数据在本机、不要求云账号
- 多 Provider 与 OpenAI-compatible 兼容，包括 Ollama / LM Studio
- 轻量、启动快、依赖少、功能可关闭
- 实用：对话、文档、知识库、MCP、Skills、轻量 Agent
- 单输入口 + 按会话的「仅规划」开关（Chat / Agent 双模式已合并，见
  `docs/history/agent-chat-path-comparison.md`）；native / prompt tool-call 双轨降级

**用户**：主用户是重视隐私和模型选择的桌面用户，以及需要本地自动化的技术型用户。专职
程序员可能使用 Chatless，但不会把它当主力 IDE Agent。专业开发者“看不上编码深度”不构成
失败。

**表达方式**：正确说法是“轻量、本地优先、兼容多种模型的通用 Agent，也能处理代码相关
任务”；错误说法是“Chatless 要替代 Cursor、Claude Code 或 Codex”。

**当前明确不做**：自研代码编辑器、补全、LSP、IDE 深度集成；默认依赖
Docker、Qdrant、常驻 sidecar；强制云后端或云账号；企业级多 Agent 编排 / swarm / A2A
作为核心能力。

**已退出「不做」清单**：Windows 免安装包——自 v0.7.0 起发布流水线附带
`*_portable.zip`，数据仍写现有用户数据目录；免安装版应用内更新仍走安装程序，想继续
免安装就得手动下载下一版 ZIP（`docs/windows-portable.md`）。加一项「不做」或收回一项，
都改这一节，不要在功能文档里另写一份。

**移动端（已批准的实验）**：Android 是正式批准的实验方向，不是正式发布承诺——
PR #220（touch-first Android agent）已于 2026-12-01 合入，v0.9.0 的 release 已附带
Android 预览版 APK（仅 arm64，文件名带 `preview`）。范围、取舍和验收见
[#212](https://github.com/kamjin3086/chatless/issues/212)；本决定取代
2026-09-30 那次 triage 记录里「无 Android/iOS 承诺」的结论，也取代 #72 当时
「暂时没有移动端计划」的表述。iOS 仍不在范围内。移动端默认权限边界单独记在
`docs/default-permissions.md`。

## 功能准入

实现或扩大范围前，必须书面回答：

1. 服务的是核心用户，还是想象中的边缘用户？
2. 是否强化「本地、兼容、轻量、实用」中至少两项？
3. 为什么不能用 MCP、Skill 或可选包实现？
4. 关闭后能否接近零启动、内存和包体成本？
5. 真实场景和可衡量成功标准是什么？
6. 谁维护测试、安全、跨平台和兼容？

以下理由单独成立则否决：竞品有；看起来先进；模型可能会用；以后也许有需求。

**实验 → 毕业 → 退出**：先做 Labs / 实验且默认关闭 → 观察至少两个版本周期 → 看重复使用
率、任务完成率、性能成本 → 达标才进入正式能力，否则改为 Skill/MCP 或删除。

**资源比例（按里程碑，不是按热点）**：60% 核心稳定性、性能、兼容、安全；25% 主用户实用
功能；10% 可选能力包；5% 前沿实验。热点（A2A、Computer Use、swarm、Next major）不得挤压
Core。

**模块化硬约束**：可选包不得改 Core 启动路径、默认权限、默认依赖；新能力默认关闭，直到有
证据证明主路径需要它；用 feature flag 或设置项隔离，禁止“先做进主路径再考虑拆包”。

## 能力分层

新功能必须落入其中一层，无法归类则先不要做。

- **Core（默认最好，始终维护）**：多 Provider、本地模型、参数策略；本地 SQLite、隐私、
  会话与消息；稳定流式渲染、thinking 分离、长会话性能；Prompt 管理、附件、基础文件能力；
  轻量 Agent 运行内核（事件、取消、审批）；权限与审批 UX（ToolCard、allowlist）
- **官方可选包（默认零成本，关闭后接近不存在）**：Knowledge / RAG / 本地嵌入、MCP 客户端、
  Skills、WebDAV 同步、Coding Pack（项目搜索、解释、diff 预览、受控脚本）；
  后台任务类高级自动化仍是计划项，`main` 上目前没有对应实现
- **扩展生态（优先 MCP / Skill，不进核心）**：浏览器自动化、Computer Use、GitHub / Notion /
  数据库等第三方服务、远程 Agent、A2A、专业办公或垂直工作流
- **禁止进入产品身份**：代码编辑器、补全、云沙箱、自动 PR；默认扫描整机或默认开放
  Desktop/Documents/Downloads；为“看起来先进”引入的框架（LangGraph、云端 Agent SDK、
  微服务、RSC 重构）

Coding Pack 证明通用 Agent 能处理代码，不是 Chatless 的身份。

## Vendor-submitted provider PRs

A provider whose service the PR author sells or works for does not enter a built-in
provider list — search, models, sync, or any other — regardless of patch quality.

These lists are a maintenance commitment, not a distribution slot. Every entry is an
adapter this repo keeps working against somebody else's API, indefinitely, and result
quality cannot be tested from CI without that vendor's own key. A vendor is also, by
construction, the party with the least to lose from us carrying it.

The supported path for a new service is unchanged and needs no core change: MCP servers
and Skills, added by the user in their own settings.

Disposition on arrival: close as not planned citing this section. Do **not** open a
technical review round — a request-changes review promises a merge this policy has
already ruled out, and restarts the ping cycle at our cost.

## 路径规划：在当前场景中把任务交给 Agent

> 状态：方向提案，不是约束。本节只约束「探索要按实验→毕业→退出走」，
> 不承诺具体形态、平台或版本；它与本文件其他节的区别就在这里。

这一方向源于在 Steam Deck 上安装软件时引发的思考：Agent 即使具备执行能力，把任务和
上下文交给它仍可能很费劲。以下明确探索方向与验证路径，具体交互形态待验证。

### 真实痛点与 JTBD

掌机打字慢；即使有语音输入，复制内容、指明对象和补充当前状态仍需手动完成。

**JTBD**：当我正在游戏或使用桌面软件、键鼠输入不便时，我希望直接指出眼前的对象、用简短
语言表达意图，让 Agent 带着必要上下文接手任务；我只需补充它真正缺少的信息、作关键决策，
然后回到原来的活动。

关键认知是：**软件可被 Agent 操作，与人能轻松、准确地把任务交给 Agent，是两个问题。**
API / MCP 提供执行能力，Skill 提供领域知识与操作方法；语音降低表达意图的成本，但不能
独自解决“这个是什么、在哪里、当前状态如何”。上下文交接和执行后的反馈同样属于交互。

Chatless 的机会在于把这些环节接成可用的委托闭环，让本地桌面入口的价值体现在用户少搬运
上下文、少切换应用、少重复解释。Steam Deck 是暴露摩擦的真实起点，价值也可能延伸到普通
桌面；是否通用要靠场景验证。AI 键、系统浮层、“Steam Deck 感知模式”是候选载体，不能用
入口数量或“一键完成一切”的承诺替代任务完成效果。

### 做好的条件：减少整个委托过程的负担

- **原地交接**：唤起 → 指明对象并表达意图 → 交接必要上下文 → 执行与关键决策 → 结果与
  返回原场景。语音、文字、选中内容、截图或文件是互补入口；用户不必先学会拼装 prompt。
- **上下文准确且可控**：优先使用明确选中的对象及软件提供的结构化状态。捕获内容应可见、
  可纠正、可移除，并携带来源与时效；对象歧义或状态过期时做最小澄清，不能把推测当现场。
  本地捕获与向所选模型发送是两个边界，用户应知道哪些内容会离开设备。
- **主动但不打扰**：主动捕获只在用户开启的模式和授权范围内发生；触发条件、数据范围、
  保留周期和暂停方式必须明确。先验证按需捕获，再验证主动感知的增益，避免持续监听、
  全屏采集、频繁建议或抢焦点成为使用前提。
- **决策也能轻松完成**：补充信息、预览关键改动、批准、拒绝、取消与查看结果，应能通过
  当前设备完成。复用现有权限与审批，让确认次数与风险相称；不让每一步都退回键盘聊天框。
  看见上下文不等于获准修改它。
- **失败后仍能继续**：能力缺失或捕获失败时，保留用户已表达的意图，说明缺少什么并允许
  手动补充；关闭浮层能回到原软件。收益按设置、等待、纠错和审批在内的总成本衡量。

### 边界与验证顺序

能力归属：入口、上下文交接和设备适配先作为**官方可选包中的 Labs 实验**，默认关闭；
游戏 / Mod 管理等领域操作通过**扩展生态的 MCP / Skill / 软件 API**承接。Core 复用已有
会话、Agent 运行内核、取消和审批。外部 Agent 桥接是后续 adapter 选项；不重做专业软件，
也不为此另建 Harness 或权限体系。

1. **先验证一次交接**：选 Steam Deck 上一个反复发生的真实任务，记录现有“语音填框 +
   手工复制”的过程；原型只验证主动唤起、指明对象和最小上下文交接，测量交接耗时、
   手动搬运次数、误解与纠正次数。优先复用已有语音输入，不先扩建语音系统。
2. **再完成一个闭环**：接入一个已有能力覆盖的低风险任务，验证设备上的审批、取消、结果
   返回和失败恢复。与原方式比较总耗时、任务完成率及重复使用意愿；若只是更快打开聊天框，
   却把负担转移到配置、确认或纠错上，就回退简化。
3. **有证据后再泛化**：在第二个桌面场景验证可复用性，再决定是否加入限定触发的主动捕获、
   更多设备适配或外部 Agent。按上文“实验 → 毕业 → 退出”评估，不因掌机场景直接承诺
   移动端、全平台覆盖或通用 Computer Use。

实现前还需确认 Steam Deck 游戏模式 / 桌面模式下的唤起、焦点、捕获和权限可行性，指定
平台测试与维护责任，并基于实测设定验收阈值。关闭后接近零成本、启用后的帧率 / 耗电 /
延迟以及上下文发送量都属于验收；无法控制成本时缩小范围或退出实验。

## Harness 演进

Chatless 已有 Agent 骨架（StreamEvent、AgentLoop、Tool pipeline、MCP、Skills）。短板是未
收口为可持久化控制平面。演进原则：渐进接线，禁止推倒重来。

**必须保留**：单输入口 + 按会话的「仅规划」开关；native + prompt tool-call 双轨，兼容 Ollama / LM Studio /
老旧 compatible 端点；本地优先（Tauri + SQLite + 可选本地 embedding）；ToolCard 审批、
filesystem allowlist、停止/取消；现有 Skills（SKILL.md）资产，现代化应兼容而非替换；多
Provider 策略委派与参数修正。

**优先收口（P0/P1），不要另起炉灶**：持久化 AgentRun / 事件日志，历史从事件投影而不只靠
`message.content`；per-run 取消与解析器状态，先队列隔离再谈并行；Provider 能力协商（tools、
usage、structured output、continuation），缺能力则降级。

已收口的不再列在这里（它们仍是必须保留的部分）：`ConversationEventLog`、
`ContextWindowManager` 都已接到主路径（`src/lib/mcp/agentLoop/AgentLoopRunner.ts`、
`src/lib/mcp/agentLoop/AgentRunControlPlane.ts`），`PromptEnvelopeBuilder` 经
`src/lib/mcp/agentLoop/buildAgentPromptEnvelope.ts` 接入；旧 `ToolCallOrchestrator` 已删除。

**禁止**：引入 LangGraph / 云端 Agent SDK / 微服务作为核心运行时；单 Agent 还不能恢复、
审计、取消时就做 swarm / subagent 平台；用重写 UI 框架或 RSC 来“现代化 harness”；破坏
compatible 回退路径去对齐某一家最新 API。

Subagent、Worktree、A2A、Computer Use 都是可选 adapter，且排在单 Agent 可恢复之后。

## Coding Pack

适用于 `src/lib/mcp/**`、`src/lib/skills/**`、`src/lib/agentWorkspace/**`、
`src/lib/filesystem*/**`、`src-tauri/src/filesystem/**`、`src-tauri/src/sandbox/**`。

允许 Chatless 处理代码相关任务，证明通用 Agent 实用；不允许与 Cursor / Claude Code / Codex
正面竞争。

**允许（可选、需授权、默认可关）**：会话显式绑定工作目录（`@WorkDir`，见
`docs/default-permissions.md`），不默认扫描整机；递归 glob / grep（`fs__search`）、分段读取、
路径别名；解释代码、日志、配置；`fs__write` / `fs__edit` 写入前审批，配合 file-history 的
「改动的文件」与 diff 预览；只读 git status/diff/log，写操作按风险分级、禁止默认 force；
受控运行 lint / test / 脚本（`shell__run`）并结构化结果；只读注入 `AGENTS.md` 等项目说明。

**禁止**：内置编辑器、补全、LSP、云沙箱、自动 PR、多 Agent 编码编排；把搜索/修改/验证全部
塞进不受限 `shell__run`；扩大默认 FS/HTTP/Opener 权限来“方便编码”；未授权工作区、未审批
写入、未确认的破坏性 git/shell；让普通聊天用户承担 Git worktree 或并行写仓库的复杂度。

**验证方式**：先做只读理解 + 小修改预览，用挂载率、复用率、任务完成率决定是否加深。需求弱
就维持可选；需求强也只加深 Pack，不改产品身份。实现时复用现有 allowlist、ToolCard、审批和
`@WorkDir`，不要平行再做一套权限模型。

## 质量预算

保持轻量、兼容、高性能。数字回归时，功能让路或降为可选包。

**性能与体积**：Core 安装包增幅控制在约 10–15% 内，不把 ONNX 大模型打进默认安装包；冷启动
P95 回归 < 10%，测两套（无 MCP/RAG，以及全功能）；流式首 token 不因审计/日志层明显变慢；
可选服务（MCP、ORT、远程目录）不得阻塞首屏。

**正确性**：禁止用模拟 embedding 冒充本地 RAG，模型不可用就明确禁用；普通聊天（无工具
调用的运行）与 prompt tool fallback 必须保持可用；测试必须真实收集并失败即失败，禁止
`MODULE_NOT_FOUND` 被吞掉仍绿；CI 门禁项不得 `continue-on-error`（release 作业里那些只作
提示的 lint / updater 检查除外，阻塞版 lint 在 CI 里照跑）。

**安全（纵深，但不为安全牺牲兼容）**：工具副作用走运行时策略，不靠模型自律；收紧 CSP 与
HTTP/FS/Opener 默认范围，用户授权目录另开；Shell 以工作区 + 审批 + 尽量白名单为主，不只靠
危险命令黑名单；Trace/日志默认不含 prompt、tool args、文件内容。

**兼容**：保留 Ollama、LM Studio、OpenAI-compatible、无 tools 端点；依赖升级按兼容矩阵整组
进行，不追 latest，Next major 不与 Harness 绑定；禁止未 pin 的 git `branch = main` 依赖进入
发布路径——pin 的落点是 `src-tauri/Cargo.lock` 里的具体 commit：`rmcp` 的 manifest 写的就是
`branch = "main"`，靠 lock 固定到 `#9349f5cb…`，所以升它是一次有意的动作，不该是 `cargo update` 的顺手结果；不引入 Redux、RSC 全面服务端化、next-intl、Qdrant 必选后端等重型方案。
