# Chatless

本地优先的桌面 AI 聊天应用。核心域是"模型能自主动手做多少事"：一次工具调用要经过解析、策略判定、用户审批，然后才被执行。

> 标注：括号里的代码名以 `main` 为准，都能直接搜到。曾经这里写着两个名字"来自尚未合并的实现"（PR #85）——那个 seam 在 2026-10-12 就合了，留着那句话只会让人去搜一个不存在的问题。

## Language

### 授权与审批

**审批回答 (ApprovalDecision)**:
用户对一次工具调用的三种回答之一：`once`（仅本次）、`always`（以后同类不必再问）、`unrestricted`（免问该范围）。它的含义随作用域变化，见下三条。
_Avoid_: 授权结果、批准级别

**记住目录**:
`always` 在文件系统作用域下的实际效果——把该目录连同日常权限写入允许名单，此后同目录内的操作不再询问。名单镜像进 Rust，真正拦住访问的是 `src-tauri/src/sandbox/mod.rs`（见 ADR-0004）。删除操作永远拿不到这个待遇。脚本授权下的可写挂载目录是另一种能力，见「脚本授权」与 ADR-0007。
_Avoid_: 文件系统自动授权、永久授权

**全局免问**:
`always` 在 shell 作用域下的实际效果——持久化地关掉 shell 审批，影响所有会话，不只当前这个；写这个开关的是 `src/lib/mcp/accessPolicy.ts` 的 `setGlobalAccess`。
_Avoid_: 永久授权

**会话免问**:
`unrestricted` 的效果——只在本会话内免问，进程结束即失效。**免问覆盖什么按作用域不同**，别一律说成「整个作用域」：
fs 免的是**那一个目录**（递归授予，删除操作那次只授予目录本身）；shell 免的才是整个 shell 作用域；其它 server
免的是**那一个 server + tool**（knowledge 的三个读合并成一个桶）。真正执行免问的是会话授权存储里的那几条授予
（`src/store/conversationAccessStore.ts`，写入点在 `src/lib/mcp/pipeline/ToolExecutionPipeline.ts` 的 `serverGate`），
不是策略算出来的字段。
_Avoid_: 临时授权、会话信任

**脚本执行 (Script run)**:
模型生成的一段 JavaScript 在 Chatless 内运行的一次执行；它产出的是工具结果，不是终端会话，也不是操作系统命令。
_Avoid_: Shell、终端命令、代码沙盒（暗示独立容器或主机文件系统）

**脚本授权 (Script grant)**:
用户允许脚本在当前会话或以后所有会话运行的决定，默认开启以便安装后立即可用，可在设置中随时关闭。它独立于单次工具审批和脚本网络授权；开启后不再逐条命令确认。
_Avoid_: 脚本权限（会与文件权限混淆）、永久授权、按命令批准

**脚本网络授权 (Script network grant)**:
独立于脚本授权的网络能力决定，默认开启以便立即使用，可在设置中关闭；关闭时脚本没有网络宿主对象。
_Avoid_: 联网权限（Android 系统权限是另一层）、自动网络访问

**脚本工作区 (Script workspace)**:
应用私有、供脚本保存临时脚本和中间数据的区域，不属于用户文件，也不改变挂载目录授权。
_Avoid_: 沙盒目录、用户目录、挂载目录

**脚本宿主 API (Script host API)**:
脚本运行时可调用的显式异步能力集合：已授权挂载目录的文件操作、可选网络和时间/时区；未注入的能力在脚本中不存在。
_Avoid_: 系统 API、Node API、Shell 命令

**调用级授予 (CallScopedGrant)**:
允许名单没覆盖、但用户刚批准了的那次调用所需的**一次性**路径权限。调用结束即回收，不会让一次批准活到下一次调用。
_Avoid_: 临时权限、路径授权

**策略快照 (Policy snapshot)**:
一次工具调用开始前读齐的判定输入（各作用域的免问状态、自动授权配置、允许名单目录）。由 pipeline 一次读好后作为普通参数传进去，策略判定不回头去读 store——这是个调用约定，不是一个类型。
_Avoid_: 权限缓存

### 路径与别名

**别名 (Alias)**:
模型可以引用的目录短名，形如 `@WorkDir`。每个别名背后必须有一个已授权目录，否则不解析。
_Avoid_: 路径变量、短路径

**@WorkDir**:
指向会话工作区的别名。当用户自己挂载了目录时，它指向那个目录；否则指向会话自带的工作文件夹——后者在模型真正要落盘时才创建。
_Avoid_: 工作目录（易与 shell cwd 混）

**挂载目录**:
用户在会话里主动挂上来的自己的目录。存在时，`@WorkDir` 让位给它，不再额外生成会话工作文件夹。
_Avoid_: 绑定目录

**未解析别名 (findUnresolvedAlias 检出)**:
参数或命令里仍带着 `@别名` 但背后没有已授权目录的状态。这是要被拒绝的——放过去就会造出一个字面量叫 `@WorkDir` 的文件夹。
_Avoid_: 无效路径

### 工具调用

**调用 (ToolInvocation)**:
模型请求的一次工具执行：哪个 server、哪个 tool、什么参数。
_Avoid_: 请求、任务

**解析后的调用 (FilesystemCallResolution)**:
把别名落成真实路径之后的调用，附带关于它的 facts：主路径、命中的目录、文件操作种类、有没有未解析别名。能被 adapter 执行的那份调用从这里取。
_Avoid_: ResolvedInvocation（与 ToolInvocation 太近）

**工具风险 (ToolRisk)**:
一个 server + tool 组合的读写性质：`read` / `write` / `create` / `delete`，外加 `unknown`——没登记进来的名字就是 `unknown`，兜底策略由调用方明说，表自己不偷偷兜。表在 `src/lib/mcp/pipeline/policy/toolRisk.ts`，计划模式是否放行、失败后能否安全重放都从这一张表派生，但**是两个谓词，今天也不再同判**：计划模式放行任何读操作（含 `skill__*`、`system__*`、`tool_result__*`），可重放只认 `fs` / `knowledge` / `web_search` / `tools` 四个 server 上登记过的读。
_Avoid_: 只读工具列表、危险工具、"读操作就是可重放"

**可重放 (Retryable)**:
失败后可以照原样再跑一次的调用。判据是"重跑不会多造副作用"，所以只有读操作够格；写完之后的超时不算，因为无从得知副作用是否已发生。
_Avoid_: 幂等重试

**工具策略 (ToolPolicy)**:
决定一次调用能不能跑的模块，在 `src/lib/mcp/pipeline/policy/policy.ts`。`decideFilesystemCall` / `decideServerCall` 回答放行或要问，`planFilesystemPromotion` / `planShellPromotion` 把一个审批回答翻译成状态增量；按作用域分开命名，因为同一个回答在文件系统与 shell 下含义不同。
_Avoid_: 权限检查、鉴权层

**决策 (Decision)**:
`decide*` 的产出：放行、拒绝（带机器可读原因），或者要问（带审批要转出去的载荷和批准后该授予的调用级授予）。
_Avoid_: 授权结果

**提权 (Promotion)**:
一个审批回答落到策略上的状态增量。它和"把增量写进 store / 数据库"是两件事：前者可测，后者是执行。
_Avoid_: 自动授权

**思考等级 (ThinkingLevel)**:
用户就"回答前该想多少"表的一次态：`auto | off | minimal | low | medium | high | xhigh | max`。`auto` 是独立一档，含义是"什么都不下发，由模型决定"，不是被藏起来的默认值——它恰好等于有等级概念之前的行为。未收录的模型只能显示为未验证并什么都不发，绝不把用户选的等级悄悄换成邻近的另一档。
_Avoid_: 推理开关、深度思考档位

**思考作用域 (ThinkingScope)**:
一条思考等级可以声明在三个地方：该模型的默认值、本会话、仅下一条消息。优先级是消息 > 会话 > 模型默认，界面上必须同时说出"当前是哪一级"和"这句话是谁说的"，因为后者才告诉用户去哪里改。选 `auto` 的含义是"这一层不再表态"，而不是存下一个叫 auto 的值；消息级只活到它所属的那次发送。
_Avoid_: 全局思考开关（不存在一个地方存着所有答案）

**思考载体 (ThinkingCarrier)**:
某个 provider 表达思考等级的方式：`reasoning_effort` / `thinking_level` / `thinking_budget` / `ollama_think` / `model_alias` / `unsupported`。等级是用户的话，载体是网关的话；两者分开，加一家 provider 就是往映射表里加一行数据，而不是多一个分支。
_Avoid_: provider 特判、reasoning_effort（那只是其中一种载体）

### 内置扩展

**内置扩展 (BuiltinExtension)**:
官方审核、随主程序一起构建的可选系统功能，用描述符声明自己的能力和接入点。可信代码，不是第三方插件，没有独立进程。
_Avoid_: 插件、应用（应用是文档 B 的 Session App）

**贡献描述符 (ToolGroupContribution)**:
扩展一项能力的事实源：server、工具定义、分组、可用性谓词、执行器工厂。构造期必须轻量、无业务 I/O、无全局副作用；运行期 I/O 只发生在可用性谓词里（如 knowledge 每步查一次库）。其余位置都是从它派生的视图。
_Avoid_: 往 TOOL_GROUPS 手写条目（那是被退役的手写旧路）

**扩展注册表 (ExtensionRegistry)**:
启动时从描述符一次性构建的只读索引，不另存一份相同事实；任一描述符校验失败整个构建被拒（带问题清单抛错），不把半坏的配置带进运行时。
_Avoid_: 运行时可变注册表

**组装入口 (assembly)**:
把具体窄接口（如会话知识库存在性检查）注入能力文件的唯一接线处；导入边界门只豁免这一个文件。
_Avoid_: 能力文件直接 import store 或 DatabaseService

**可用性谓词 (availability)**:
每个模型步骤实时判定能力在当前会话是否成立（如会话是否挂载知识库）。抛异常只隐藏自己那组工具，不影响其他能力。
_Avoid_: 全局静态开关（知识能力是逐会话的）

**注册态 (Registered)**:
贡献已装配、命名空间被占用（外部 MCP 不能重名，禁用时也算占用）。注册表
的 `group()/groups()/serverClaim()` 视图。它不代表能力可用。
_Avoid_: 把“已注册”当“已启用”或“可用”

**可用态 (Available)**:
所属扩展已启用 且 可用性谓词在当前会话成立。`availableGroups()/availableGroup()`
视图；工具注入只看它。历史记录（粘性/pending）只能披露仍可用的组，不能复活
不可用的组。目录发现看的是启用态：发现只揭示能力存在（未挂载也要能搜到、
才能请求挂载），注入才受可用态门控。
_Avoid_: 历史加载记录复活已撤销的能力；用可用态门控目录发现

**暴露态 (Exposed)**:
本轮真正注入模型的工具集合，由注入器从可用态与加载记录推导。
_Avoid_: 在注册表里存储它（它是派生视图，不是事实）

**授权态 (Authorized)**:
具体调用通过核心审批与执行器自身的数据范围检查后才算授权。执行路由只按
启用态的工具身份分发：未挂载的知识调用仍到达执行器的范围错误（迁移前
行为），禁用扩展在路由层直接无适配器。
_Avoid_: 用可用态拦截执行（会把执行器自己的错误挡掉）

**粘性加载 (stickyWhenLoaded)**:
组被 tools__search 拾取后是否在后续步骤继续注入。默认 true；“撤销挂载就该消失”的能力声明 false。
_Avoid_: 在 promptBuilder 里硬编码例外组名

**接管 (replaces)**:
已迁移能力把同名核心实现交还给贡献的声明通道。只能点名已迁移命名空间清单里的那一个，且只解除该命名空间的保留。
_Avoid_: 通用重命名、跨命名空间解锁

### Provider 与密钥

**目录 (catalogue)**:
应用内置的 provider 清单。判断"这是不是用户自己的端点"，唯一依据是它在不在目录里。
_Avoid_: 用 `isUserAdded` 判断自建（见下）

**isUserAdded**:
只说明"用户启用了这个 provider"。从目录里启用 Azure OpenAI、OpenRouter、Groq、New API 时它同样是 `true`。
_Avoid_: 自建标记、用户添加的端点——它区分不了目录内与目录外，曾经因此让所有托管服务静默变成免密（徽标消失、发送门打开、请求吃 401）

**requiresKey**:
"要不要催用户填密钥"，由 `resolveRequiresKey({catalog, strategy, url})` 一处得出：先看本地证据（回环地址、`*.localhost`、`10.`/`192.168.`/`172.16-31.` 私网段、方括号 IPv6、ollama 策略），再看目录答案，都不认识就按"用户自己的、免密"处理。
_Avoid_: 在启动流程里另行按目录重算一遍（那正是自建端点每次重启都被改回"未配置密钥"的原因）

**密钥存在即使用**:
`requiresKey` 决定的是要不要提示用户填，不是要不要发 `Authorization`。只要存着密钥就发出去，否则一个"免密但用户填了密钥"的端点会静默 401。

**启用模型 (`enabled`)**:
用户对"这个 provider 的哪个模型可用"的决定，按 provider 存成 `模型id -> true/false`（`specializedStorage.models.setModelEnablement`，读规则在 `src/lib/provider/modelEnablement.ts`）。缺键是**没决定**，不是关；内置静态种子读出为已启用，端点新拉到的模型一律未勾选。它只管"这个模型能不能被选中"：取消勾选不删任何东西，模型自己的命名、请求策略、参数、能力覆盖与模型级密钥都留在原处，重新勾上还是原来那一套。只有端点不再提供、并且被确认下线的模型才算下线，那时这些附属记录才一并删掉（模型级密钥故意留着）。一个 provider 的模型全关掉时它仍然出现在选择器里，只是那一行点不动。
_Avoid_: 隐藏（provider 级的显示/隐藏是另一件事，见 `isVisible`）、显示模型、软删除（下线是真的删）

**免密端点 (keyless)**:
判定为不需要密钥的端点，不发 `Authorization` 头。
_Avoid_: 占位密钥（`nopass` 之类写进代码的假凭据）——它毁掉了"已配置"与"未配置"的区别，"未配置密钥"徽标会退化成一次裸 401；服务端真要求非空 token 时，由用户自己在该 provider 的密钥栏里填哨兵值

### 参数袋与补丁

**参数袋 (parameter bag)**:
一个范围（模型、会话、下一条消息）存下来的那组可调参数。它**允许不完整**：缺席本身携带语义——`auto`、「本范围没意见」、「什么都没存」都靠缺键表示。
_Avoid_: 读取时用默认值补齐（会抹掉「用户选过」与「从没选过」的区别；迁移故意删掉的退休字段也会复活）

**参数补丁 (parameter patch) / `ModelParameterPatch`**:
一个范围真正存下的东西：只有用户碰过的键。与 `ModelParameters` 不可互换，未清洗的补丁当完整对象读就是 `undefined is not an object` 到达用户的路径（#137）。
_Avoid_: `as ModelParameters`——存储不能担保完整性，它只担保"有键则已清洗"

**清洗而非补齐 (sanitize, not complete)**:
存储边界的职责：类型不对的值丢掉（等于没选过）、数字夹进界面允许的区间、未知字段不转发；缺席照原样保留。
_Avoid_: 在别处再判一次类型（边界已做过），或在写入路径上悄悄改写用户手改的值

### Skills

**技能索引 (Skill index)**:
模型在这一轮里能看见的那份 skill 清单（`src/lib/skills/skillIndex.ts` 的 `buildSkillIndex` → `skill-availability` + `skills-index`，用户点名过的再加一个 `skills-requested`）。索引只给 id、名字和描述，**描述就是路由面**——模型靠"Use when …"决定要不要用它。超预算时一档一档退（代码里叫 `rung`：`full` / `names` / `none`），从不给半份清单：先退成只给名字（每条仍在，靠 `skill__guide(id)` 读），名字也装不下才退回常驻行 + `skill__list(query)`。读指南正文的入口是 `skill__guide(id)`；索引只有一个装配点——对话侧的 prompt envelope（`src/lib/mcp/injection/promptBuilder.ts` 调 `skillIndexBlocks`），将来加子 agent 也必须复用它（#235）；`skill__get_template` 读的是包内文件，作者把 `SKILL.md` 当资源指名时拿到的也是同一份正文，但它的职责是模板不是路由。索引里的名字不算读过，正文也不会因为被点名就自动注入。
_Avoid_: skill catalogue（"目录"已被 provider 清单和 `tools__search` 的目录占用）、技能列表、按关键词预加载正文

**触发方式 (skill invocation policy)**:
谁能启动一个 skill，由 SKILL.md 决定而不是用户偏好：默认双方都可；`disable-model-invocation: true` → 仅用户（模型侧索引里根本不出现，因此无从自动加载，但仍在对话的 `/` 面板里可选）；`user-invocable: false` → 仅模型（从 `/` 面板隐藏）。两个开关同时成立时按"仅用户"解，因为让模型自动加载是更该否掉的一侧。界面上只读显示，不提供覆盖——否则内容与偏好会各说一套，而同步出去的另一台设备内容还可能不一样。
_Avoid_: 调用控制（本词汇表里"调用"已经是 ToolInvocation）、`triggers`/关键词匹配（已删，路由是描述的职责）、`allowed-tools`（规范里意味着免审批，Chatless 不从中授予任何东西，见 ADR-0004）

**内置技能 (Built-in skill)**:
随应用一起打包的 skill：正文是 bundle 里的 `SKILL.md`（`src/lib/skills/builtin/`），不是磁盘上装出来的目录。它属于应用版本，所以与工具描述走同一条路到达模型、被同一个解析器读，也不会被删掉或升级成与代码不一致的样子。它只有一个会被问到的问题——**这台设备支持它吗**（`platforms`），答案在代码里，因此**没有用户开关**：唯一能被关掉的后果，是把应用自己的知识顺手关掉。同名时它赢过安装技能，因为那个 id 在别处也指向它。
_Avoid_: 官方技能（`origin.kind==='official'` 说的是来源可信，不是内置）、预置技能/种子技能（暗示会从磁盘铺一份再让用户改）、内置 skill 的开关（今天没有，也不该有）
