# 更新日志

## [Unreleased]

## [0.9.3] - 2027-01-02

### zh-CN

- 自定义模型服务现在分别保存工具调用方式。可以查看当前模型实际使用的方式，也可以在支持的兼容接口上手动测试原生工具调用。旧设置无法确定归属时，需为该服务重新选择。
- 修复部分流式回复中工具调用消失、Qwen 文本格式无法识别和思考后没有正文的问题。无法解析的调用会明确显示为未执行，不再把协议内容直接铺在聊天里。
- 桌面端新增 Git 和 Shell 内置指南。手机和桌面会根据任务和可用工具提前提供对应指南，部分工具报错后也会补充缺失的说明，不自动重放失败操作。
- 输入框的网络搜索可以选择关闭、智能联网或优先联网。已有搜索开关会保留，首次使用需主动选择。开启后搜索词可能发送给所选搜索服务。
- Android 预览版新增 QuickJS 脚本工具，可用于计算、处理文本和操作已授权文件夹。脚本执行和脚本联网是两个独立设置，新安装和旧版未标记的脚本设置迁移时默认开启。关闭网络搜索不会关闭脚本联网；如需限制，请分别在运行设置中关闭。
- 改善手机多行输入、附件菜单和日志分享。一次性图片在消息保存后移出输入框，发送失败时不会覆盖新草稿；会话文档和文件夹授权继续保留。

### en-US

- Tool-call preferences now stay with each configured service. See the effective mode and optionally test native tools on supported compatible endpoints. Ambiguous legacy settings require a new choice for that service.
- Fixed lost streaming tool calls, some unrecognized Qwen text formats and empty answers after reasoning. Unreadable calls are marked as not executed, with protocol details collapsed.
- Added desktop Git and shell guides. On both platforms, matching tasks and selected tool failures can bring in relevant built-in instructions without automatically replaying an action.
- Choose Off, Smart or Prefer Web from the composer. Existing search choices are preserved; new users opt in. Search terms may be sent to the selected provider.
- Android preview adds QuickJS for calculations, text processing and work in granted folders. Script execution and script network access are independent and default to on for new installs and migration of unversioned script settings. Turning off web search does not disable script networking. Disable them separately in runtime settings if needed.
- Improved mobile multiline input, attachments and log sharing. One-shot images leave the composer when the message is stored. Failed sends do not overwrite newer drafts, and conversation documents and folder grants remain available.

## [0.9.2] - 2026-12-30

### zh-CN

- 手机设置分为模型、网络搜索、技能、运行设置和关于。技能可查看全文，内置技能有标记，自定义技能可停用。

- 模型管理、运行设置和关于页统一了卡片和触控样式。运行设置集中管理工具轮次与超时、模型重连、上下文压缩和日志导出。

- 手机端新增两项内置技能：附加文件夹的工作方式，以及如何整理手机上下载的东西。此前每一轮对话都要带上整套 Android 使用说明（约 2400 字），现在常驻的只有几条必须知道的平台事实（约 600 字），其余经验按需在 `skill__guide` 里读取；文件工具的说明与失败提示也精简到参数契约和下一步。内置技能没有开关，随应用版本一起更新，用户安装的 skill 不受影响。

- 手机端的服务详情页（点开一家模型服务后的那一屏）按手机尺寸重排：服务地址与 API 密钥改成上下两栏、整行可点，按钮从 24px 换到 44dp；模型列表的筛选（思考 / 工具）与刷新、批量、添加改成带文字的按钮并允许换行（手机上没有悬停，光图标配提示词没用）；模型名过长时折行显示而不是被省略号砍掉；模型行上的体检按钮不再悬停才出现。

- 手机端修复自定义模型服务首次不拉取模型、空白聊天页思考等级入口不可用和指令高亮光标偏移的问题；补齐默认模型与思考等级的星标、手机端折叠与重试提示、网络搜索与网页抓取、两行会话标题和「关于」页（版本、作者与检查更新）。
- Android 版本更换为 Chatless 图标；发布说明改为更新优先、中文完整排在英文之前，并从 `public/android-latest.txt` 附带最新 ARM64 预览版 APK 直链。
- 手机端新增会话导出弹窗，可导出 Markdown、PDF 和包含工具调用、运行事件、审批与检查点数据的完整 JSON；右上角三点菜单改为更大触控行、图标与分组布局，并接入导出入口。
- 手机设置改用底部导航，模型详情可整页滚动，长模型名完整换行。聊天顶栏不再显示会话标题，给当前模型留出空间。
- 手机和桌面端在输入框显示上下文预算使用百分比，接近阈值时变黄，达到阈值时变红。自动压缩在模型请求之间进行，复用有效摘要，原始聊天记录不变。工具失败只显示灰色短提示，展开可查看详情。
- 点击输入框右侧的进度环，可查看上下文用量和会话请求、响应 token 统计，也可手动压缩。空闲时立即压缩，运行中则等到安全的请求间隔再处理。
- 长任务压缩后可保留原始目标、后续修正、工具执行状态和最近的工具附件引用。修复大结果分页时重复生成附件、预览挤占小窗口，以及误把附件保存成功当作工具成功的问题。
- 可设置回答结束后自动折叠过程的延迟，折叠栏显示总耗时。网络和服务错误提供简短说明，可展开查看原始信息。
- 上下文百分比低于 1% 时显示 1%；通知支持左右滑动关闭并可点关闭按钮；「关于」页链接和检查更新直接打开系统浏览器中的 GitHub/Releases。
- 手机和 PC 端默认所有已配置模型都支持视觉，不再要求逐模型设置「视觉能力」；模型不支持图片时直接显示服务商返回的错误，模型列表移除视觉筛选和手动覆盖菜单。
- 工具报错由模型判断下一步，不再由应用自动重试。模型断连时只重试当前模型请求。正常答完后，过程照常折叠，摘要保留工具失败次数。
- 手机设置新增「网络搜索」页，可配置搜索提供商及密钥等选项，并按手机触控尺寸重排；输入框搜索面板的配置入口直接进入该页。手机端暂时隐藏 MCP 入口；会话参数与模型参数弹窗改为全高手机布局、可换行参数行和更大的触控控件。

### en-US

- Android Settings now includes Models, Web Search, Skills, Run settings and About. Read a skill in full, identify built-ins and turn off custom skills.

- Models, Run settings and About share a touch-friendly layout. Run settings groups tool limits, model reconnection, context compression and log export.

- The phone ships two built-in skills: how to work with a folder the user attached, and how to tidy up what is on the device. Every step used to carry the whole Android instruction set (about 2,400 characters); what stays always-on is the handful of platform facts a model cannot infer (about 600), and the operational know-how is now read on demand through `skill__guide`. Folder tool descriptions and rejection messages were trimmed to the parameter contract and the next step to match. Built-in skills have no toggle and travel with the app version; skills you install are unaffected.

- The provider detail on a phone - the screen behind one provider in the list - is laid out for the phone: address and API key stack as full-width tappable rows with 44dp controls, the model toolbar's filters (reasoning / tools) plus refresh, batch and add are labelled buttons that wrap instead of an icon row clipped at the edge, a long model id wraps rather than ending in an ellipsis, and the per-model health check no longer waits for a hover a phone never sends.


- On Android, custom providers now fetch models on first setup, the blank-chat thinking selector is available, and command highlights align with the caret. Added default stars for the model and thinking level, folded run progress with retry controls, web search and page fetch, two-line conversation titles, and an About screen with version, author and update check.
- Android now uses the Chatless launcher icon. Release notes lead with changes, keep all Chinese before English, and include the latest ARM64 preview APK link from `public/android-latest.txt`.
- Added a conversation export dialog on Android for Markdown, PDF, and a complete JSON archive with tool calls, run events, approvals and checkpoints. The header overflow menu now uses larger touch rows, icons and clearer grouping, with an export entry.
- Android Settings now uses bottom navigation. Provider details scroll as a single page, long model names wrap, and the chat bar makes room for the model by omitting the conversation title.
- Desktop and Android now show estimated context budget usage as a percentage, turning amber near the threshold and red at it. Automatic compression runs between requests and reuses valid summaries without changing chat history. Failed tools show a muted label with details on demand.
- Tap the context ring to see usage and session input/output token totals or request compression. It runs immediately when idle or between model requests during a run.
- Long tasks can retain the original goal, corrections, tool outcomes and recent attachment references across compression. Fixed recursive attachment creation on page reads, oversized previews in small windows and storage success being mistaken for execution success.
- Adjust the delay before completed work folds and see total elapsed time on the folded row. Network and provider errors now include a short explanation with expandable details.
- Context percentages below 1% now show 1%. Notifications can be dismissed left or right with a close button, and About links/update checks open GitHub Releases in the system browser.
- Android and desktop now treat every configured model as vision-capable by default, removing per-model vision flags and the vision filter; unsupported models surface the provider's own error instead of a local block.
- Failed tool calls go back to the model for a decision instead of being retried automatically. A disconnect retries only the current model request. Completed answers fold normally and keep the tool failure count visible.
- Added a mobile-adapted Web Search settings page on Android, reachable from both Settings and the composer search panel. MCP entry points are hidden on Android for now. Session and model parameter dialogs now use full-height mobile layouts with wrapping parameter rows and larger touch controls.

## [0.9.1] - 2026-12-24

### zh-CN

- 选择工作区目录后会立即在该目录下新建会话并切过去，不用再手动点一次「新建会话」；归档的工作区仍然只选中、不建会话，恢复后才建。

- 输入框上触发的面板（#、@、/ 以及知识库上拉选择）在任何主题下都不再透明，宽度与输入框保持一致：长条目读得清、选得中，布局也不再跟输入框错开。

- 打开或切换会话直接落到对话最底部，不再停在最后一条用户消息上；开场跳转不会再被当成用户上滑而关掉跟随模式。

- 每一轮的中间过程（工具调用与思考）折成一条摘要行（「N 次工具调用 · 思考 X」）：回复进行中展开可见，回复完成自动折叠，点击可展开看细节；手动展开/折叠过之后以手动为准。

### en-US

- Picking a workspace directory now creates and switches to a new conversation there right away; the second "New conversation" click is gone. Archived workspaces still only get selected, and create once restored.

- Panels opened from the composer (#, @, / and the knowledge-base popover) are opaque in every theme and as wide as the input box, so long entries stay readable and selectable and the layout stops mismatching the input.

- Opening or switching a conversation lands at the bottom of the thread instead of the last user message; the opening jump no longer reads as a user scroll and turns follow mode off.

- A turn's intermediate process (tool calls and thinking) folds into one summary row ("N tool calls · thought for X"): open while the reply streams, folded once it completes, click to expand the details; a manual toggle takes over afterwards.

## [0.9.0] - 2026-12-21

### zh-CN

#### 升级前请先备份数据

首次升级会自动删除所属会话已不存在的 Agent 运行记录及关联数据，不再单独询问，且无法撤销。今后删除会话也会一并删除对应的运行历史，并将应用管理的工具结果文件加入清理队列。

#### 模型与聊天

- 修复部分接口无法识别图片的问题（#288）。OpenAI 兼容接口使用带媒体类型的数据 URL，Ollama 使用裸 Base64，也兼容旧会话中保存的裸 Base64 图片。
- 模型列表改为手动刷新。点击「立即更新」后，在「管理模型」中勾选想使用的新模型。停用模型会保留其配置；刷新时，服务端已下线的模型及其配置会被移除，大量移除前会要求确认。
- 模型和会话参数分为常用和高级选项。旧设置自动迁移，会话可以继承或覆盖模型参数，也可以明确不发送某个参数。
- 未发送的草稿按会话保存。修复重新打开应用后重试时找不到已选模型，以及切换回答版本时正文与编号不一致的问题。

#### 工具与界面

- 取消挂载知识库后，该知识库的检索工具立即退出当前会话。与内置能力重名的外部 MCP 服务器会自动加上 `_external` 后缀。
- 输入 `/<id> 正文` 可为本轮指定技能。技能卡片显示谁可以触发它。跨设备同步会传递停用状态，卸载不会删除其他设备上的技能文件。
- 设置、历史、统计、导出和工具提示支持更多中英文切换。应用内更新说明也会跟随界面语言。
- 减少调整窗口大小时重复查询窗口状态的次数，修复 macOS 上点击关闭按钮退出时可能出现的崩溃。

### en-US

#### Back up your data before upgrading

The first upgrade automatically deletes agent runs and related data for conversations that no longer exist. This one-time cleanup is irreversible and has no separate confirmation prompt. Deleting a conversation now removes its run history and queues app-managed tool result files for cleanup.

#### Models and chat

- Fixed image recognition failures on some providers (#288). OpenAI-compatible endpoints receive typed data URLs and Ollama receives raw Base64. Images stored as raw Base64 in older chats still work.
- Model lists now refresh manually. Use **Refresh now**, then enable new models in **Manage models**. Disabling a model keeps its settings. Refreshing removes models the provider no longer lists and their settings, with confirmation before large removals.
- Common and advanced controls are now separate. Existing settings migrate automatically. Chats can inherit model parameters, override them or omit individual parameters from requests.
- Unsent drafts stay with their chat. Fixed retries losing track of the selected model after relaunch and replies showing the wrong text when switching versions.

#### Tools and interface

- Detaching a knowledge base immediately removes its search tools from the chat. External MCP servers whose names conflict with built-in capabilities automatically get an `_external` suffix.
- Use `/<id> your message` to select a skill for one turn. Skill cards show who can invoke each skill. Sync propagates disabled states without uninstalling files on other devices.
- More settings, history, analytics, exports and tool messages follow the interface language. In-app release notes now switch between English and Chinese too.
- Reduced redundant window state checks during resize and fixed a crash that could occur when quitting with the close button on macOS.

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