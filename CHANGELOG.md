# 更新日志

## [Unreleased]

### zh-CN

- 手机端新增「设置」界面：左侧用图标在「模型」「技能」「日志」之间切换，返回键回到打开它的地方，下次打开还停在你上次看的分页。此前手机上没有任何地方能看到技能——模型会读随应用安装的内置技能，机主却看不到有哪些、也关不掉自己装的。技能点开可以看正文；随应用安装的技能标着"内置"并说明它没有停用一说，标题按界面语言显示、完整换行，不再被截成半句英文；行底下不再摆着整段说明，点行尾的提示图标才给一句口语化的交代（模型读的仍是原来那份 frontmatter）。抽屉右上角的齿轮现在进的是这个设置。

- 手机设置界面重做了一遍观感：三个分页共用一套标题行、说明行和行卡样式，暗色模式下不再是黑底白框的空心卡片；模型服务列表与技能列表同一套行样式与按钮，服务详情里的「返回模型服务」也走了翻译。原来飘在模型页右下角的「日志导出」悬浮按钮取消，改为设置面里的「日志」一节——手机不接电脑时把现场带出去的那条路，如今有自己的位置和一句说明。

- 手机端新增两项内置技能：附加文件夹的工作方式，以及如何整理手机上下载的东西。此前每一轮对话都要带上整套 Android 使用说明（约 2400 字），现在常驻的只有几条必须知道的平台事实（约 600 字），其余经验按需在 `skill__guide` 里读取；文件工具的说明与失败提示也精简到参数契约和下一步。内置技能没有开关，随应用版本一起更新，用户安装的 skill 不受影响。

- 手机端的服务详情页（点开一家模型服务后的那一屏）按手机尺寸重排：服务地址与 API 密钥改成上下两栏、整行可点，按钮从 24px 换到 44dp；模型列表的筛选（思考 / 工具 / 视觉）与刷新、批量、添加改成带文字的按钮并允许换行（手机上没有悬停，光图标配提示词没用）；模型名过长时折行显示而不是被省略号砍掉；模型行上的体检按钮不再悬停才出现。

- 哪些模型可用现在由用户勾选：聊天页模型下拉里的**管理模型**（手机上点提供商那一行的“已启用 N / 共 M”）打开**选择模型**面板，勾选、全选、反选都即时写入；关掉一个模型只是关掉它，各自的命名、请求策略、参数与模型级密钥都留着，重新勾上还是原来那一套。正在用它发送的会话改为未选择模型，全局默认一并清除，其他会话的选择不动。
- 模型列表不再自己刷新：打开模型下拉、进入设置的模型列表、检查连接都不会悄悄拉取一次；要新列表就点面板里的**立即更新**。新拉到的模型默认未勾选。端点不再提供的模型会被连同附属记录移除；一次要移除超过 20 个或超过列表一半时先弹**确认移除这些模型**，确认前那些行标着“远端已下线”留在列表里。
- 面板会显示“上次更新：…”；从没拉取过就不显示这一行。拉取失败、端点没返回任何模型、点得太密都各自说明原因，列表保持不变。

- 与内置能力同名或归一化同名的外部 MCP 服务器（如 `web`、`system`）现在在保存、JSON 导入和启动加载时都会自动改名（加 `_external` 后缀），不再等到连接时才发现被内置能力抢先。

- 手机端的四个服务器名（`android_countdown`、`android_document`、`android_photos`、`android_directory`）现在在所有平台都由内置能力占用，不再只占用其中三个：桌面上与它们同名（或归一化同名）的外部 MCP 服务器同样会在保存、导入、加载时自动改名为 `_external`，改名后照常可用。

- 对话中途取消挂载知识库后，检索工具立即消失：历史里的“发现命中/待加载”记录只能继续显示仍然可用的能力，不会复活数据已经撤销的能力（其他工具组的粘性行为不变）。
- 用外部 MCP 配置连接与内置扩展同名的服务器时会被直接拒绝并提示改名，不再静默地让扩展抢先占有名字。

- 用 `/<id> 正文` 可以把某个 skill 点名给这一轮：模型会收到"用户本轮点名"的提示，正文里的文字原样保留；以斜杠开头的普通文本（例如 `/quiet …`）不会被当成点名。
- Skill 卡片与详情页显示每个 skill 的触发方式：仅模型可用、仅用户可用，或两者皆可。这只是说明，能不能做某件事仍由应用自己的权限决定。
- skill 清单超出提示词预算时不再整份消失：先退成只列名字（仍可用 `skill__guide` 读取正文），连名字也放不下才退回一行提示加 `skill__list(query)` 搜索。
- 读取 skill 包内文件不再每次都要审批（`skill__list_resources`、`skill__get_template`）；新建、修改、删除、导入导出这类操作照旧要确认。
- 旧会话里那些已下线的 skill 工具名现在标为"已移除的 skill 工具"并指出替代工具，不再按旧名字显示成一个仍在工作的工具。
- 移除了一套与对话执行并行的 skill 执行机制（执行计划面板、动作审批队列、动作卡片等）。它们没有任何入口可以触发，因此日常使用没有变化；读取 skill 仍然只有 `skill__guide` 一条路。
- macOS 上点 X 退出后不再弹「Chatless 意外退出」：动态载入的 ONNX Runtime 从不卸载，进程收尾时它的 C++ 静态析构撞上仍在抢锁的运行时线程，抛出的 libc++ 异常把进程 abort 掉（退出码 134）。现在退出统一走事件循环的收尾，再用 `_exit` 离开，见 `docs/macos-exit-crash.md`。

### en-US

- The phone has a Settings screen, with an icon rail on the left switching between Models, Skills and Logs; Back returns to wherever it was opened from, and the next opening comes back to the section you left. Before this there was nowhere on a phone to see skills at all: the model read the guides that ship with the app while the person holding the phone could not see which existed or switch off one they had installed. A skill opens to its full text; one that ships with the app carries a built-in mark, says why it has no off switch, and is titled in the interface language so the name reads in full instead of being cut off mid-English-sentence. What a guide covers is one plain sentence behind the info control at the end of the row, not a paragraph under every title (the model still reads the name and description written in the skill's own frontmatter). The gear in the conversation drawer now opens Settings.

- The phone's settings got a visual pass: the three sections now share one header, hint and row style, a dark theme no longer draws hollow white outlines around every card, and the provider list uses the same rows and buttons as the skill list. The "back to providers" label is translated. The floating "Export logs" pill that used to sit over the model list is gone: log export now has a Logs section of its own, with the sentence that says what it is for.

- The phone ships two built-in skills: how to work with a folder the user attached, and how to tidy up what is on the device. Every step used to carry the whole Android instruction set (about 2,400 characters); what stays always-on is the handful of platform facts a model cannot infer (about 600), and the operational know-how is now read on demand through `skill__guide`. Folder tool descriptions and rejection messages were trimmed to the parameter contract and the next step to match. Built-in skills have no toggle and travel with the app version; skills you install are unaffected.

- The provider detail on a phone - the screen behind one provider in the list - is laid out for the phone: address and API key stack as full-width tappable rows with 44dp controls, the model toolbar's filters (reasoning / tools / vision) plus refresh, batch and add are labelled buttons that wrap instead of an icon row clipped at the edge, a long model id wraps rather than ending in an ellipsis, and the per-model health check no longer waits for a hover a phone never sends.

- The phone's four server names (`android_countdown`, `android_document`, `android_photos`, `android_directory`) are now reserved by built-in capabilities on every platform, instead of three of them. A desktop MCP server configured under one of those names is renamed to `..._external` at save, import and load time, and keeps working under the new name.

- Which models are usable is now the user's pick: **Manage models** in the chat's model dropdown (on the phone, the provider's count row) opens the **Choose models** panel, and a tick, a select-all or an invert is saved at once. Switching a model off only switches it off - its label, request strategy, parameters and per-model key all stay, and ticking it back returns the same row. A conversation that was sending with a switched-off model ends up with no model selected and the global default is cleared; other conversations keep their choice.
- The model list no longer refreshes on its own: opening the dropdown, opening the model list in settings and a connection check each used to pull a list nobody asked for. Press **Refresh now** in the panel when you want a new list, and note that models arriving from a refresh are not ticked. An id the endpoint stopped offering is removed with its side records; when more than 20 ids, or more than half the list, would go, a **Remove these models?** dialog asks first, and until it is answered those rows stay marked **No longer offered**.
- The panel shows **Last updated …**, and shows nothing for a list that was never fetched. A failed pull, an endpoint that answered with no models, and a click that came too soon after the last one each say so, and the list is left as it was.

- `/<id> your message` names one skill for this turn: the model is told the user asked for it, and the text you typed stays intact; prose that merely starts with a slash (for example `/quiet …`) is not treated as a name.
- Skill cards and the detail view show each skill's invocation policy - model-only, user-only, or both. It is a description, not a permission: what a call may do is still decided by the app's own policy.
- A skill list that overruns the prompt budget no longer disappears whole: it falls back to names only (guides stay readable through `skill__guide`), and only if even the names will not fit does it collapse to the standing line plus `skill__list(query)`.
- Reading files inside a skill package no longer asks for approval every time (`skill__list_resources`, `skill__get_template`); create, edit, delete, import and export still confirm.
- Tool names retired from the skill tool set now render as a removed skill tool with its replacement in older conversations, instead of looking like a tool that still works.
- Removed a second skill execution mechanism that ran beside the conversation loop (execution plan panel, action approval queue, action cards). Nothing could reach it, so day-to-day behaviour is unchanged; reading a skill still goes through `skill__guide` alone.
- Quitting with the window's X on macOS no longer raises "Chatless quit unexpectedly". The dynamically loaded ONNX Runtime is never unloaded, so process teardown ran its C++ static destructors against its own still-locking threads, and the libc++ exception that followed aborted the process (exit 134). Exit now ends in the event loop's exit event and leaves with `_exit`; see `docs/macos-exit-crash.md`.

## [0.8.3] - 2026-11-22

### zh-CN

- 界面语言覆盖到全部页面：设置各分页、聊天与工具卡、知识库、资源、提示词、Skills、MCP、同步、统计、托盘与恢复页都会随语言立即切换，不需要重启。
- 发布说明与应用内更新提示支持中英双语，按界面语言显示对应段落（见 `CHANGELOG.md` 的双语小节格式）。
- 补全中英双语文档：README、安装指南、贡献指南与常见问题/故障排查互相链接。
- 此前只显示中文的文案改为跟随界面语言：模型说明、关于页标语、更新提示与恢复页。

### en-US

- Interface language now reaches every screen: each settings tab, chat and tool cards, knowledge base, resources, prompts, skills, MCP, sync, analytics and the tray and recovery views switch immediately, without a restart.
- Release notes and the in-app update prompt are bilingual and show the section that matches the interface language (see the bilingual entry format in `CHANGELOG.md`).
- Added cross-linked bilingual documentation: README, installation guide, contributing guide, and the FAQ and troubleshooting pages.
- Copy that used to be Chinese-only follows the interface language now: model descriptions, the About tagline, the update prompt and the recovery view.

## [0.8.2] - 2026-11-20

### 功能与体验
- 会话侧栏支持按工作区或时间分组，可归档和恢复工作区，主导航可单独折叠。
- 新会话页以输入框为中心。输入 `/` 选技能、`#` 选提示词、`@` 选 MCP 服务或工作区文件；这些入口也可通过 `+` 打开。
- 工具审批弹窗并列说明两种模式，并提示哪些操作仍需确认。

### 修复与性能
- 会话工具现在使用实际绑定的项目目录：`@WorkDir`、相对路径和命令的默认目录不再指向独立的会话产物目录。绑定工作区不会自动授予文件权限。
- 界面外壳出错时，可在恢复页重新加载或关闭桌面窗口。
- 减少启动时的重复数据库查询，延后非必要任务，让会话历史和输入框更早可用。
- 应用窗口预设或恢复窗口尺寸时，将窗口限制在当前屏幕的可用区域内，避免在 Windows 缩放场景下超出屏幕。

## [0.7.4] - 2026-10-19
### 修复
- 请求不再自行附带 `stop` 列表（四个对话模板边界 token）：用户没有设置过的采样参数不再替他发出去；模板泄漏仍由客户端在流里截断，行为不变
- 时间上下文只精确到日期：同一会话连续两轮请求的 system 前缀逐字节一致，服务端的前缀缓存才有机会命中（此前每分钟变一次，等于整段重新 prefill）
- 改了会话参数后，输入框下方不再多出一条「参数」标签占用一行高度；会话参数入口仍在右上角菜单
- 托盘图标点击恢复窗口：Linux 上点击图标打开菜单，菜单第一项是「显示窗口」；Windows/macOS 保留点击切换。菜单里任何一项执行前都会先把窗口带回来，并移除了多余的「最小化」
- 托盘菜单不再因为一个已最小化的窗口而看起来「点了没反应」

### 优化
- 玻璃主题重做：窗口只有一层玻璃，全应用只有一处实时模糊；侧栏变成同一张玻璃上的平面区（用分隔线代替第二张卡片），输入框是唯一抬起来的面
- 没选壁纸时，背景收敛为单一色相的柔雾（此前青/蓝/琥珀三层渐变压在每个强调色后面）
- 选了壁纸时按「氛围」处理：一次降采样并烘焙模糊（长边 1600），旧壁纸自动补生成，再压一层暗色或白纱，把任何照片压进可读范围。代价是壁纸更接近氛围而不是相册——这是正文与次要文字对比度下限的必然结果
- 弹窗、菜单、通知与提示改为近不透明，长文字不再压在照片上
- 「减少动态效果」现在是关闭实时模糊并改用更实的填充，而不是把模糊半径调小（成本一样，观感更差）

## [0.7.3] - 2026-10-19
### 修复
- 请求不再携带应用自己的内部字段（调度器租约、请求 ID、内部标记、流式开关等）：严格校验的服务端（如 build.nvidia.com）不再对所有模型回 `400 Unsupported parameter(s)`
- 同一个参数不再同时以应用内名称与线上名称出现（如 `maxTokens` 与 `max_tokens`），提供商不认识的通用参数也不再下发
- 测试连接不再把「请求失败」显示成「响应内容为空」：错误原样上报；走 SSE 传输的提供商在 400 时也会带上服务器自己的说明，而不是只有固定话术
- 参数对话框与发送读同一个已清洗的参数袋：手改过的非法值（例如把 temperature 写成 `"0.9"`）不再显示成「已选中」而线上却没有；保存时也不会把这类值再写回存储

### 优化
- 聊天页首屏 JS 从 866 kB 降到 594 kB：Markdown 渲染器改为按需加载，扩展页也不再预加载它
- 移除未使用的代码高亮组件及其依赖，安装树少约 8.6 MB

## [0.7.2] - 2026-10-16
### 功能
- 思考强度（thinking level）成为可选的统一概念：各提供商自己的字段——Anthropic 的 effort、Gemini 的 thinkingLevel（2.5 回落到 budget）、Ollama 的 think、把档位写进模型名的网关——统一在一处翻译成线上协议
- 模型选择器旁边新增思考档位快速切换：显示当前生效的档位与"由谁决定"（本会话 / 本模型默认 / 提供商），`Alt+D` 沿档位阶梯步进；思考的布尔开关废弃
- 每个模型都有可选档位，并且可以显式选择"不发送思考参数"，档位控件不再对未验证的模型整体失效
- 回答完成后会说明这次思考花了什么：实际发出的档位、承载它的字段、端点报告的 reasoning token 数与耗时；端点没上报就写"未上报用量"，不编数字
- 自建 / 自托管端点不再强制要求 API Key：新建提供商时按目录判定是否需要凭据，留空就按无密钥对待

### 修复
- 收起会话列表后，输入框撞到宽度上限就不再居中、贴靠左边缘；内缩改用 padding，宽度上限与消息列保持一致
- 消息与输入框统一为同一个宽度上限，输入框跟着窗口一起变宽；思考档位菜单改为朴素样式，弹层不再透光
- 命令行与外部工具调用在工具卡片那一行的预览改成可读的一句话，超长由所在行截断，不再显示截半的转义串
- Gemini 的提供商行从未被匹配上，导致参数对话框把真实可选项藏了起来
- 会话参数缺少停止序列时不再让每次发送都失败；参数在存储边界处清洗，而不是被直接信任
- 回答里的"思考"行保留，去掉与之重复的聚合视图
- macOS 上还有一条窗口事件路径会重入 Tauri 事件循环，导致 CPU 占满、初始化永远完不成
- Agent 执行 shell 命令时按真正运行它的机器来规划，Linux / macOS 不再套用 Windows 的 shell 规则
- 提示词预算按文本实际使用的语言估算长度，英文请求不再套用中文的除数

## [0.7.1] - 2026-10-04
### 修复
- 修复 0.7.0 启动后卡在"正在初始化模型服务"、窗口无法拖动、鼠标显示繁忙图标的问题。原因是 0.7.0 新增的窗口圆角逻辑在窗口事件回调里调用了 Tauri 的窗口查询接口，等于在事件循环内部再向事件循环投递消息并等待返回，形成持续的消息循环把主线程占满（进程 100% CPU），前端初始化因此永远无法完成。现在改为直接向 AppKit 查询窗口是否最大化/全屏，不再回调 Tauri。


## [0.7.0] - 2026-10-04
### 功能
- Agent 运行时重构为统一执行路径，使用原生工具完成任务：真实进程（可中断、按会话隔离）、精确文件编辑、可搜索的文件系统，并统一了信任模型（一次批准覆盖整个文件夹，而不是逐个文件）
- 会话工作区放到用户可见的位置，支持通过 @WorkDir 附加文件夹；覆盖已有文件的写入会保留可恢复副本
- 文档知识库检索流水线完善：按文档持有分块、分页与游标读取、引用范围、语义索引与再生血缘，并提供可复现的检索评估
- 提示词缓存：每轮请求组合出单一可缓存的系统提示，并按提供商统计缓存用量
- 输出长度预算统一到一处（默认 8192）
- 新增提供商 OrcaRouter、MixRoute、Novita 及网关归因；移除已下线的 Yi 和 GitHub Models
- Windows 免安装包（portable），以及可选的"关闭到托盘"
- macOS 使用自绘窗口外观（自定义标题栏、玻璃主题）

### 修复
- 修复模型自行编造回合结束标记导致的"你的消息好像没发完"问题：现在会拦截上游泄漏的对话模板标记，并忽略模型自造的下一轮
- 修复流式输出时聊天视图有时不跟随滚动的问题（改为用户意图门控 + 逐帧跟随）
- 修复 macOS 加固运行时下内置 ONNX Runtime 动态库无法加载的问题（新增 entitlements，保留加固运行时）
- 修复请求取消与流式终止的保留、队列请求与多调用恢复顺序、agent 请求隔离与恢复边界
- 修复 MCP 启用在执行阶段的强制校验，以及 npx/uvx 缺失时只提示不修复的问题
- 修复知识库范围、读取游标与引用范围的问题
- 空回答现在标记为终态，而不是留下一个空白气泡

### 优化
- 所有面向模型的提示词改为英文，并新增守卫测试防止回退（回答语言仍跟随用户）
- macOS 界面视觉统一：配色统一为 slate、圆角层级归一、玻璃主题与浅色主题对齐、页面留白与控件层级更清晰
- 对话内容与输入框宽度随窗口自适应（在保持可读行长的前提下变宽）
- macOS 窗口四角改为原生视觉圆角（透明窗口 + 10pt 裁剪，最大化/全屏时自动恢复直角）
- 思考内容改为独立通道渲染，不再逐 token 打标签
- 不依赖当前会话的技能/工作流提示词改为英文，并清理确认无引用的提示词资产


## [0.6.2] - 2026-02-05
### 功能
- 支持管理和使用skill，改进整体的工具调用和处理任务稳定程度（更推荐使用较新的模型，工具调用支持较好）
- 聊天改为agentloop形态，支持常见系统级操作，能配合调用skill、网络搜索、mcp、以及内部tool协同完成agent任务
- 新增通过WebDav同步（感谢@qqlcx5 的PR），改进同步功能，支持提示词、skil元信息、用户设置偏好、提供商配置等的同步

### 修复
- 减少可能发生的代码中吞字符的问题
- 修复一些提供商下使用时存在重复发送请求的问题
- 修复一个因为网络搜索工具调用时，因为响应的内容解析错误而导致的问题
- 工具调用稳定性优化，覆盖更广更全，解析更可靠

### 优化
- 聊天界面面板风格统一化
- 聊天界面内容渲染速度和性能优化


## [0.5.0] - 2025-11-11
### 修复
- 一些提供商兼容问题
- 代理修复

### 优化
- 聊天界面优化
- 界面性能优化



## [0.4.7] - 2025-10-23
### 修复
- 修复思考栏不支持ollama中新的思考支持策略的问题，现在不管是JSON格式的thinking字段还是think标签都能很好的渲染思考栏

### 优化
- 重构LLM消息的处理和消息事件派发等机制，解耦渲染行为和事件派发机制

## [0.4.6] - 2025-10-22
### 功能
- 重试功能增加版本机制，重试体验更好

### 优化
- **重大性能优化**：优化应用启动流程，显著提升启动速度
  - MCP服务启动延迟从1.2秒增加到5秒，避免与首屏加载竞争
  - MCP服务完全异步化，各服务独立启动互不阻塞
  - 应用启动不再等待MCP服务完成，大幅提升响应速度
- 聊天界面的样式和气泡样式优化
- markdown渲染优化
- 思考栏效果改善


## [0.4.5] - 2025-10-17
### 修复
- 修复提供商无法正常更改策略的问题
- 其他问题修复

### 优化
- AI模型设置-提供商界面的部分细节优化


## [0.4.2] - 2025-10-10

### 修复
- 聊天界面mcp调用渲染错误问题
- 输入框文本滚动异常，使用mcp引用时光标错位问题

### 优化
- 大量的界面优化，改善UI交互
- 改善部分字看不清楚，界面层次不够的视觉问题
- 部分动画优化，AI回复时的渲染时机优化
- mcp调用体验和流程优化
- 系统内置提示词提取和代码整理优化
- 思考栏拆分在多个位置显示，不再使用单一思考栏，各思考栏独自渲染和计时
- 渲染时markdown的实时渲染和处理优化


### 功能
- mcp增加授权批准机制，支持在设置中进行设置


## [0.3.17] - 2025-09-19

### 优化
- 聊天界面布局和展示效果调整优化，界面整洁度增加
- 聊天时错误消息不再显示空白气泡，失败消息不进行存储
- 提示词界面布局和展示效果调整优化，界面整洁度增加
- 提供商配置和展示、设置优化，不再使用卡片式布局，调整设置菜单位置和按钮位置
- 提示词选择时，Enter不直接发送，而是将提示词代入到输入框，这可以方便修改和确认
- 聊天的提示词唤起功能逻辑重构，界面优化
- AI提供商设置，设置模型列表缩进，位置优化，检查机制优化
- 其他界面效果优化

### 功能
- 个性化设置中新增界面大小调整
- 记住应用关闭前的位置和大小，在打开时恢复

### 修复
- 修复聊天时的几率闪屏问题，去掉从其他位置切换到会话时那个很奇怪的显示会话栏变化的动画
- 修复对话时，标题生成偶尔会自动使用ollama的模型来生成标题的问题
- 修复提供商状态保存和检查，保存时机调整，代码重构
- 修复提示词唤起后的光标错位问题
- 消息渲染支持各种格式，包括Markdown能渲染的各种格式以及一些特殊格式如表格、数学公式、图片不能显示时的效果等


### 已知问题
- 将MCP指令从面板代入到输入框后，光标轻度错位
- 知识库搜索不工作


## [0.3.16] - 2025-09-11

### 优化
- 不再通过移出文本框的方式自动触发提供商检查，以免造成不必要的卡顿和复杂竞态
- 提示词选择时，Enter不直接发送，而是将提示词代入到输入框，这可以方便修改和确认


### 修复
- 提供商状态保存和检查存在的问题修复
- 主动对接口声明不需要压缩响应的Header，以避免响应内容解析失败


## [0.2.0] - 2025-02-15

### 新增
- 支持自定义聊天主题
- 新增 API 日志查看功能

### 修复
- 修复知识库文档上传失败的问题
- 修复部分情况下无法保存设置的 bug

### 优化
- 提升本地 AI 模型加载速度
- 优化 UI 响应性能

---

## [0.1.0] - 2025-01-01

### 新增
- 初始版本发布
- 多 AI 提供商支持（OpenAI、Anthropic、DeepSeek 等）
- 本地 AI 模型支持（Ollama 集成）
- 知识库功能（文档上传和检索）
- 隐私优先设计（本地数据存储）
- 跨平台支持（Windows、macOS、Linux）
- 现代 UI 界面（Next.js 15 + TailwindCSS 4）
- 聊天历史管理
- 丰富的设置选项
- 智能文档检索
- 提示词管理
- 使用统计和分析