# Skills：现状与边界

> 状态（2026-11-25 按 `main` 重写）。上一版有 940 行，其中大半是设计期蓝图——执行器、事件总线、
> 独立的 FS 权限模型、五种执行模式、Hooks 生命周期、那份数据库表——它们**从来没有实现过**，
> 并行的那套执行引擎也在 2026-11 被删（#237、#244）。今天的 Skills 是「一套资产 + 一条缝」。
> 想读当年的设计意图，去 git 历史；不要再往本文里补设计。

## 一句话

Skills 是内置或用户安装的 `SKILL.md` 资产。模型通过索引和 `skill__*` 工具按需读取；
只有随应用打包的内置指南可以由组装器直接提供。**没有第二个执行引擎**——技能不产生自己的
运行、审批、事件或预算，全部复用 Agent Loop 与 ToolPolicy（
[ADR-0001](adr/0001-tool-policy-is-pure-pipeline-owns-side-effects.md)、
[ADR-0003](adr/0003-one-tool-risk-table-two-predicates.md)、
[ADR-0004](adr/0004-rust-allowlist-is-the-filesystem-enforcement-point.md)）。术语以 `GLOSSARY.md`
为准（技能索引、触发方式、`rung` 三档都在那里）。

## 数据怎么走

| 环节 | 在哪 |
|---|---|
| 取资产（内置技能） | `src/lib/skills/builtin/`：`sources.ts` 是清单（id、适用平台、`SKILL.md` 原文），`index.ts` 把它变成与磁盘技能同一种 `Skill` 记录，`SkillManager` 在 `loadAllSkills()` 里并进来。随包走的东西没有磁盘目录，所以没有 path、没有更新通道、没有卸载 |
| 取资产 | `src/lib/skills/SkillManager.ts`：本机技能目录（`getSkillsBasePath`，`appDataDir()` 下的 `skills/`）、zip 导入（`importFromZip`）、git clone / 更新（`cloneFromGit`、`updateSkillFromGit`）、远程下载（`RemoteSkillLoader.ts`、`LocalSkillLoader.ts`） |
| 记账，不是门禁 | `integrity.ts` 记来源种类（official / third_party / local / unknown）与内容哈希；`SkillValidator.ts` 校验 SKILL.md 格式，但**今天没有安装路径调用它**；`dependencyChecker.ts` 只在界面里给安装建议（`src/components/skills/DependencyInstallGuide.tsx`）。别把这一列当成"装之前都会过一遍"——它不是 |
| 解析 | `SkillMdParser.ts` 读 frontmatter。它真正读的键是固定的（`READ_KEYS`：`name`、`description`、`version`、`author`、`dependencies`、`tags`、`category`、`hooks`、`triggers`、`actions` 加三个触发键），**大小写敏感**（`Allowed-Tools` 不认），而 `types.ts` 里的 `parameters` 根本不在读取名单里。`triggers` / `actions` 虽在名单里被读出来，但**路由不读它们**（`skill__list` 的输出也不带），它们存在的意义是那份拼写告警名单。告警本身也只认**近似键**：与已知键编辑距离 ≤ 2 或形状匹配 invocation / allowed-tools 才报，`foo: bar` 静默忽略。`allowed-tools` 既吃空格分隔字符串也吃 YAML 列表 |
| 用户点名某个技能 | `src/components/chat/skillsSlash.ts` 只回答「哪些技能可被点名」并取出已点名的 id，**插入动作在 `src/components/chat/ChatInput.tsx`**，候选面板是 `src/components/chat/input/SkillMentionPanel.tsx`；消息带着 `explicitSkillIds` 下去，`skillIndex.ts` 把它单独收成 `skills-requested` 提示块（order 15），由 `src/lib/mcp/injection/promptBuilder.ts` 拼进 system prompt（拼装走 `src/lib/mcp/agentLoop/buildAgentPromptEnvelope.ts`） |
| 模型自己读技能 | 发现类：`skill__list` / `skill__guide` / `skill__list_resources` / `skill__get_template` / `skill__check_deps`；管理类：`skill__install` / `uninstall` / `enable` / `disable` / `update` / `edit_resource`。定义在 `src/lib/mcp/nativeTools/skillUnifiedTools.ts`，执行在 `src/lib/mcp/pipeline/adapters/SkillUnifiedAdapter.ts` 与 `src/lib/skills/skillFileOperations.ts` |
| 谁能启动一个技能 | frontmatter 的 `disable-model-invocation` / `user-invocable`（`src/lib/skills/invocation.ts`）——这是权威 |
| 权限 | `ToolPolicy` 加 Rust 的文件系统允许名单（ADR-0004）。`SKILL.md` 里的 `allowed-tools` **不授予任何东西**：`SkillMdParser` 解析它，没有任何谓词读它，界面今天也不展示它。它是作者的愿望，不是权限 |

顺带一个同名陷阱：`src/lib/skills/sandbox/`（`ProcessSandbox`、`validators/CommandValidator`）还活着，
但它服务的是 `shell__run`（`ShellExecutorAdapter.ts`）与**后台进程的生命周期**——切换或删除会话时停掉本会话
的进程、输入框预热它的可用性——不是技能执行，技能那一半已经没了。策略层还有第二组同名：内置的 `skill`（查风险
表）、外部 MCP 的 `skills`（自带审批名单）、已退役但名字仍留在 `src/lib/mcp/toolNaming.ts` 与 `policy.ts` 里的
`skills_fs`。三者互不归一，改判定前先确认改的是哪一个。

## 内置技能（#269）

应用自己的操作知识也是 skill，但它的来源是 bundle，不是磁盘：`src/lib/skills/builtin/sources.ts`
列出 `id` + 适用平台 + `SKILL.md` 原文，`builtin/index.ts` 用同一个 `SkillMdParser` 把它变成普通
`Skill` 记录，`SkillManager` 负责并进列表。三条规则是这一节的全部内容：

1. **适用性只问平台**。`platforms` 省略就是所有平台；`builtinSkillsForPlatform(platform, sources)`
   是纯函数，平台由调用方给（`SkillManager` 用 `getRuntimePlatform()`），所以能被表驱动测试。
   不在本平台适用的技能**不进列表**，而不是进列表后算禁用——用户不该看见一条自己用不了的技能。
2. **没有开关**。`SkillManager.enableSkill/disableSkill/toggleSkill` 对内置 id 直接不干活，
   `skill__enable` / `skill__disable` / `skill__uninstall` / `skill__update` 明确回答"它内置在应用
   里"，`skill__list_resources` / `skill__edit_resource` 说它没有自己的文件（正文由
   `skill__guide` 读）。界面上是一条只读说明加"内置"标记，不是灰掉的开关。
3. **同名时内置赢**。被盖住的安装技能仍在磁盘上，但那个 id 在别处也指向内置记录，所以列表里
   只留一条并打一行 warning。新安装在所有平台保留清单里的 id；但如果旧技能只和其他平台的
   内置项同名，完成本机清单加载后仍可正常启停、卸载，显示的也是用户自己的名称和描述。
4. **内置项不同步**。列表、单条查询和存在性检查都排除本机内置记录；同 id 的旧删除标记
   保留但不发送。持久化时保留内置来源，避免重启后磁盘清单尚未加载就把它当成用户记录。

清单里有五条。Windows、macOS 和 Linux 共用两条：
`chatless-desktop-git`（检查仓库、提交、认证和 PR）与 `chatless-desktop-shell`（解释器、引号和后台进程）。
未知平台不加载这五条，用户安装的技能仍按原有规则提供。Android 有三条：`android-file-work`（附加的文件夹怎么读、怎么数、怎么写）、
`android-organizing`（手机上下载的那堆东西怎么整理）和 `android-scripting`（`script__run`
的计算、文件与可选网络宿主 API）。它们顶替的是原来每一轮都要注入的 Android 说明块——常驻部分从
约 2400 字降到约 800 字，数字钉在
`src/lib/android/__tests__/androidGuidanceBudget.test.ts`。正文用 `?raw` 打进 bundle：
vitest 原生认这个后缀，webpack 靠 `next.config.ts` 里那条 `.md → asset/source` 规则，规则没了技能
就悄悄解析不出内容。索引那一行是常驻成本，预算由 `builtinSkills.test.ts` 对着真实清单盯着。

`src/lib/mcp/prompt/platformContext.ts` 按设备提供身份、执行限制和操作前就要知道的事实，
例如 Windows 的解释器选择、桌面命令没有标准输入、手机的文件夹授权。共享组装器不维护 Git 或 Shell 教程。
`src/lib/skills/builtin/guidance.ts` 把同一份可用索引与打包清单、平台和本轮工具交叉检查。
Android 文件和脚本工具可用时，指南开头作为常驻摘要。用户点名或当前消息明确要求操作时，
对应全文替换摘要；桌面端常驻的是平台约束，只按需补充 Git 和 Shell 指南。文字匹配不加载工具，
也不会授权或执行。计划模式不额外提供这些操作指南。只读索引和手动读取途径仍然保留。

脚本返回结构化 SYNTAX 或 RUNTIME 等已知失败时，下一步可补充尚未提供的完整指南。
只用工具身份和错误码选择打包内容，不把异常文本、用户代码或外部返回值写进系统提示。
这不增加重试次数，也不重放操作。列表与摘要各自计量，旧的 Android 固定说明预算不代表整个请求。
列表过长时仍保留内置技能入口和用户技能搜索；
索引读取失败或工具禁用时不提示调用不可用的指南。平台说明不能代替工具注册、授权和审批。
桌面卡片与详情共用本地化文案，搜索同时匹配界面文案和原始元数据，不翻译模型索引。
[平台组合测试](acceptance/desktop-skills.audit.test.ts)覆盖三种调用模式；请求长度只作观察，不决定功能取舍。

给内置技能写 `SKILL.md` 有两个坑：解析器只认 YAML 块列表，`tags: [a, b]` 会被静悄悄丢掉；
正文按 `docs/prompt-language.md` 用英文写，因为它读给模型，不是读给用户。

## 那条缝：渐进式披露

只有一个入口，`src/lib/skills/skillIndex.ts`。别处不要再拼第二份技能列表进 prompt（历史上正是
第二份答案在漂移）。

- **预算**：单条描述截到 `SKILL_DESCRIPTION_MAX_CHARS`（320）；整块索引正文预算
  `SKILL_INDEX_BUDGET_CHARS`（1200）。计数单位是 UTF-16 码元而不是字节，中文因此比英文贵得多——
  索引是给模型读的，不是为了让数字好看。
- **降级阶梯**（`SkillIndexRung`）：`full`（带描述）→ `names`（只列名字，附一句先用
  `skill__guide(id)` 读）→ `none`（整块不注入）。走到哪一档由预算决定；技能列表为空时也直接是
  `none`。
- **可用性**：`skillIndexUsable(track, hasIndex)`——native 轨与 prompt 轨都能注入索引，
  `track === 'disabled'` 时整块不注入。但 `skill__*` 那组工具只在 native 请求里出现，prompt 轨
  只拿到索引文本。
- **只能用户点名的技能**不进模型的条目列表，但它们的 id 会出现在常驻那行的
  "User-invoked only, the user names them: /xxx" 里——模型知道有这些东西、且被明令不许自己加载。
- **排序按 id**：同一批技能每次发出同样的字节，system prompt 的前缀缓存不会因为界面语言或插入
  顺序漂掉。
- **纯函数**：`skillIndex.ts` 不碰 store、文件系统和时间，`skillIndexPurity.test.ts` 钉着这条，
  所以它能表驱动测试。要看阶梯的行为，先跑那个测试而不是读实现。

## 已知边界（都被测试或实现钉着，别当 bug 重报）

- `skill__list_resources` 过滤掉目录，所以 `references/` 这种子目录列不出来（只能按文件路径读）。
- `skill__guide` 一次最多返回 200 000 字符的正文。
- Hooks（`pre_execute` 之类）能被解析，**没有执行者**——写进 SKILL.md 不会有作用。
- 装依赖不靠模型：`skill__check_deps` 只是把 frontmatter 里写的依赖清单回显出来，真正给安装指引
  的是界面上的 `DependencyInstallGuide`。

## 改 Skills 之前

1. 想给技能单独一套审批 / 权限 / 预算，就是重开已经关掉的门。为什么关着写在
   ADR-0004 的 2026-11 修订（「技能包自己的文字不授予任何东西」）和 ADR-0003 的 skill 别名修订里。
2. 加一个 `skill__*` 只读工具要动**三处**：`src/lib/mcp/pipeline/policy/toolRisk.ts`（它同时决定
   planning 模式放行与免审批）、`SkillUnifiedAdapter.ts` 的路由，以及
   `src/lib/mcp/nativeTools/skillUnifiedTools.ts` 的工具清单（`src/lib/mcp/injection/promptBuilder.ts`
   按它决定这轮请求里有没有这个工具）。少了第三处，模型根本看不见它；`skill` 不在
   `REPLAYABLE_SERVERS` 里，新增读工具不改变重试语义。
3. 想往索引里多塞正文，先量预算再动常量。调大常量不叫解决，叫把问题挪给别人。
4. `SKILL.md` 模板在 `src/lib/skills/SKILL_TEMPLATE.md`（上一版把它链接成 docs/ 同目录下的文件，
   那是条断链）。
5. 子系统之间的接缝看 `docs/agents/subsystems.md`，本文只讲 Skills 自己。

## 被删掉的并行执行引擎（别再照旧文档找它）

`src/lib/skills/skillTools.ts`、`SkillExecutor.ts`、`SkillOrchestrator.ts`、`ActionRouter.ts`、
那套执行 UI（`SkillExecutionPlanPanel`、`SkillApprovalPanel`、`SkillActionCard`、
`SkillInvocationCard`、`SkillParameterForm`、`ExecutionConfirmDialog`）和它们的 store 都已随
#237 / #244 删除。今天要在代码里复核：

```bash
grep -rn "executeSkillTool" src    # 空
grep -rn "SkillOrchestrator" src   # 空
grep -rn "list_available_skills" src   # 只剩展示表、测试与历史注释
```

## 测试在哪

`src/lib/skills/__tests__/`：`builtinSkills.test.ts`（内置清单如何变成记录：平台过滤、
frontmatter、写操作一律拒绝）、`skillManagerBuiltins.test.ts`（并进列表、同名遮蔽、陈旧
`enabled` 不改内置、装到内置名字上被拒）、`skillIndex.test.ts`（阶梯与预算）、`skillIndexPurity.test.ts`
（那条缝的纯函数约束）、`skillMdParser.test.ts`（frontmatter 边界，含 `allowed-tools` 的两种写法）、
`invocation.test.ts`（谁能启动）、`skillFileOperations.test.ts`（工具名与边界）。`src/lib/mcp/pipeline/__tests__/skillBuiltinReadOnly.test.ts` 钉四个写工具对内置技能的说法。
策略侧在
`src/lib/mcp/pipeline/policy/__tests__/`；退役工具名不再被路由、也不进风险表，由
`src/lib/mcp/pipeline/__tests__/retiredSkillToolRouting.test.ts` 钉，展示层由
`src/components/chat/__tests__/toolCardPresentation.test.ts` 钉。跑法就是 `pnpm test`。

## 外部参考

`SKILL.md` 的字段形态沿用 Anthropic 的 Agent Skills 约定：
[anthropics/skills](https://github.com/anthropics/skills)。权限与审批不在这份约定里，那部分是
本仓库的决定，见上面的 ADR。
