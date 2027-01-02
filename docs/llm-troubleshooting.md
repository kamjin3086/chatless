# LLM 排查手册

## 先看东西在哪（三个平台）

两个路径分别由 Tauri 的 app config / app log 目录决定，先看这张表再下面的命令。

| 平台 | 主数据库 `mychat.db` | 日志文件 |
|---|---|---|
| Linux | `$XDG_CONFIG_HOME/com.kamjin.chatless/`（默认 `~/.config/…`）| `$XDG_DATA_HOME/com.kamjin.chatless/logs/logs.log` |
| macOS | `~/Library/Application Support/com.kamjin.chatless/` | `~/Library/Logs/com.kamjin.chatless/logs.log` |
| Windows | `%APPDATA%\com.kamjin.chatless\` | `%LOCALAPPDATA%\com.kamjin.chatless\logs\logs.log` |

数据库落在 **config** 目录而不是 data 目录：`tauri-plugin-sql` 对相对文件名用的是
`app_config_dir()`。macOS / Windows 上 config 与 data 恰好重合，Linux 上不重合——所以别拿
`appDataDir()` 去推。本机实测：`~/.config/com.kamjin.chatless/mychat.db` 有内容，
`~/.local/share/com.kamjin.chatless/mychat.db` 是个 0 字节空文件（按 `appDataDir()` 拼出来的
假路径），照着 data 目录找库会翻到它。

日志由 `tauri-plugin-log` 写（`src-tauri/src/lib.rs` 的 `TargetKind::LogDir { file_name: "logs" }`），
文件叫 `logs.log`。上限 2 MB、轮转策略 `KeepOne`：判定只在启动打开日志文件时发生一次，不在写入时
轮转——所以一轮长会话可以超过 2 MB，但上一轮会被删掉，复现完了尽早导出。

崩溃报告是**另一个目录**，而且文件名来自可执行文件、不是产品名：产品叫 Chatless，二进制叫
`chatless`，所以报告叫 `chatless-2026-11-27-141525.ips`。zsh 的 glob 大小写敏感，按产品名找会拿到
`no matches found`，看着像「根本没崩」：

```bash
ls -t ~/Library/Logs/DiagnosticReports | grep -i chatless   # 不要写 Chatless-*.ips
```

`.ips` 是 JSON（前几行元信息，后面是报告体），能直接看到终止方式。比读它更快的是终端直接起二进制：

```bash
/Applications/Chatless.app/Contents/MacOS/chatless; echo "exit=$?"
```

134 = SIGABRT（C++ 未捕获异常、Rust abort），139 = SIGSEGV，101 = panic 自己退的；0 才是干净退出。
`log stream --predicate 'process == "chatless"'` 太宽：macOS 的 WebKit 日志都挂在宿主进程名下，
一屏 `ProcessSuspension` 抓不到信号，要用的话加 `eventMessage contains` 收窄。
关窗口时弹「意外退出」那一类见 `docs/macos-exit-crash.md`。

## 只有思考，没有回答

**先确认工具协议，再判断是不是模型漏掉了回答。** 在服务的高级设置中选择模型，比较服务默认值、模型覆盖和当前生效模式。模型列表的图标只是静态提示。遇到旧的共享设置时，先记录原有状态，再为当前服务重新选择一次策略；明确选择“自动”和“重置”不同，重置会移除本服务的选择。旧设置归属不能确认时暂时禁用工具，不把它复制给其他服务。

- 搜索 `[ToolPreferences] save` 的 `acknowledged`，重启后核对 `[AgentLoopRunner] tool wire` 中的 `requested`、`scope`、`track`、`adapter`、`reason` 和 `verification`。这些信息只能证明本次决策，不能还原旧版本的选择。`eligible` 是目录大小，`serialized` 是发出的真实工具定义数；历史兼容占位符单列为 `noop`。再生成、只回答和工具轮次耗尽时不发真实工具。
- OpenAI 兼容接口可查 `[AgentLoopRunner] native stream` 的 `nativeDeltas`：这是带调用的增量数，不是执行次数。正文为空但有原生调用可能是正常的。没有增量也不能单独证明接口不支持工具。显式原生模式不会失败后改用 XML 重发。
- “测试原生调用”只在选择了适用的 OpenAI 兼容模型且工具未禁用时显示。确认目标后再点：最多两次可能计费的合成请求，不带聊天历史，不执行真实工具。完整通过或明确不支持的结论仅在本次进程内保留至多一小时。超时、鉴权失败、限流、只返回正文等不自动改变策略。排查时不要分享完整请求体、照片、服务地址或密钥。

在桌面日志或 Android 导出日志中找 `[AgentLoopRunner] step output`。每个正常结束的模型步骤记录一次：

- `finish` 是已识别的结束原因；`complete` 只表示收到完成回调，并不等于服务端明确发了 `stop`。
- `providerChars` 是 OpenAI 兼容接口交给思考分离器之前的正文长度；其他接口未上报时不能当作零。`contentChars` 是分离后、文本工具解码前的正文长度；`thinkingChars` 包括识别到的内联思考，`answerChars` 是剩余回答的长度。单位为 JavaScript 字符串长度，不是 token 数，不能相加。
- `parsedCalls` 含去重前的可读调用，`deduplicatedCalls` 是文本解码器抑制的重复数，`unreadableCalls` 是未执行卡片事件数。`dispatchedCalls` 是交给本轮运行器的请求数，不代表获得授权或执行成功。比如 `providerChars=103`、`contentChars=103`、`answerChars=0`、`dispatchedCalls=1` 表示正文交付了调用，不能按空回答处理。
- 只有思考、没有回答或调用时，普通文本请求可以额外补答一次（`recovery: true`）。补答不执行工具，不重放先前的操作。当前轮带图、完全空白、断流、轮数耗尽和重新生成不补答。只有旧照片时使用独立的无图历史；不能安全投影时跳过。查看 `recovery decision` 的 `active_media`、`unsafe_history`、`steering` 等原因。
- 搜索失败另查 `[tool] web__search FAILED` 的耗时、错误码和可用的 `category`、`provider`。只有明确的超时信号才归为 `timeout`，不能仅凭耗时判断。`unknown` 代表证据不足；成功返回空列表不等于调用失败。

这条统计不记录消息原文、思考内容或工具参数。分享日志前仍要检查其他日志行是否包含敏感信息。

## 回复答非所问 / “你的消息好像没发完”

先确认模型到底收到了什么，不要猜。

1. **先看数据库**（应用侧唯一完整的记录）：上表的 `mychat.db`。

   ```sql
   -- 你发的原文是否完整
   select role, content, length(content) from messages order by created_at desc limit 6;

   -- 模型的思考原文（segments）—— 含 chat template 控制符时一眼可见
   -- think 通常在首段但不保证；要稳就 json_each 配合 kind='think' 筛
   select json_extract(segments, '$[0].text') from messages where id = '<assistant message id>';

   -- 这一轮模型上下文里到底有什么（seq 只在单次 run 内有序，跨轮还要加 run_id 筛）
   select event_type, payload from agent_run_events where conversation_id = '<id>' order by seq;
   ```

   `agent_run_events` 里的 `user_message` 就是送进模型的内容。如果它和你输入的一致，问题就不在“消息被截断”。

2. **看得到请求体吗**：设置 → 高级设置 → 日志级别 → **调试**；级别会持久化，重启后仍生效
   （构建期设了 `NEXT_PUBLIC_LLM_DEBUG=true` 时无视级别直接开）。OpenAI-compatible 的请求体以
   `[llm-debug] request ...` 写出，单条在约 2 万字符处截断（`src/lib/llm/debugLog.ts`），内容含
   用户原文。它是 debug 级，而 Info 上限挂在**整条分发链的根节点**上（`src-tauri/src/lib.rs` 建链时
   `.level(Info)`，stdout / webview / 文件三个 target 都在它下面），事后抬 `set_max_level` 抬不过它——
   debug 记录只进开发者工具的 `console.debug`，哪儿都不落，本机日志里一条 debug 行也没有。
   所以**日志里没有 `[llm-debug]` 不等于请求没发出去**，别在这儿下结论，接着看下一条。
   （`src/lib/llm/debugLog.ts` 的头注释说这些 dump 会落进日志文件，那是旧说法，已改。）请求体被截断也别当成模型只收到这些：截的是 dump，不是请求。

3. **看 `[llm] upstream model emitted a chat-template turn boundary` 警告**。
   出现它说明上游把模型的**原始 chat template 输出**当成正文返回了：模型在自己吐出 `<|im_end|>` 之后继续“自导自演”下一轮对话，客户端把这段续写丢掉了（保留边界之前的内容）。
   常见原因是自建服务端（llama.cpp / vLLM / 网关）的 chat template 与模型不匹配。这条是 warn 级、
   不受调试开关影响，常发——拿它当「模型那边到底发生了什么」的靠得住信号。

## Chat template 控制符的处理

- 流式（`src/lib/llm/providers/thinking/turnBoundary.ts`）：在 `ThinkingStrategyFactory` 创建策略
  时统一包裹一层守卫，命中结束符即结束本轮，之后的所有 delta 直接丢弃；跨 chunk 切分的 token 也能
  匹配。清单在 `chatTemplateTokens.ts`：`TURN_END_TOKENS` 九个（ChatML 的 im_end、Llama 的 eot_id /
  eom_id / eot / end_of_text、Gemma 的 end_of_turn、GPT-2 与 Qwen base 的 endoftext、DeepSeek 的
  end_of_sentence 及全角写法），`TURN_OPEN_TOKENS` 两个，且只在已有正文时才当边界——改之前先读那份
  注释，每个 token 都标了它来自谁的模板。旧版本在这里只列了五个 token，漏了一半，别照它删。
- 显示与持久化（`src/lib/llm/chatTemplateTokens.ts` + `mcp/toolInstruction/filter.ts`）：
  只清理控制符本身（含紧随其后的角色词），不截断内容——历史数据里无法区分“模型续写”和
  “用户主动粘贴的模板”，所以截断只发生在流式路径。
- **现在没有任何 provider 会自行下发默认 `stop`**（`de65d80`）。OpenAI-compatible 的请求体里只有
  用户自己设了 `stopSequences` 才出现 `stop`：用户没设过的采样参数不该由 App 替他编。边界仍然在流
  里切（`providers/thinking/turnBoundary.ts`），这才是「续写不会显示」的原因。旧文档说 OpenAI
  compatible 会默认下发四个 token、官方 `openai` 不下发——那段已经过期。

GPT-OSS 的 harmony 标签（`start`、`end`、`channel`、`message`、`constrain`、`call`、`return` 七个，
外面各套上尖括号与竖线）是 App 有意解析的文本工具调用格式，不在这套控制符里。
