import type { RuntimePlatform } from '@/lib/utils/runtimePlatform';

/**
 * Skills 模块类型定义
 * 
 * 用于管理 Anthropic Skills 功能
 * @see https://github.com/anthropics/skills
 */

/**
 * 技能状态
 */
export type SkillStatus =
  | 'installed'      // 已安装
  | 'needs_update'   // 需要更新
  | 'missing_deps'   // 缺少依赖
  | 'not_installed'  // 未安装
  | 'error';         // 错误状态

/**
 * 依赖项类型
 */
export type DependencyType = 'python' | 'node' | 'binary' | 'mcp_server';

/**
 * 技能依赖项
 */
export interface SkillDependency {
  type: DependencyType;
  name: string;
  version?: string;
  installed: boolean;
}

/**
 * SKILL.md frontmatter 解析结果
 */
export interface SkillFrontmatter {
  name: string;
  description: string;
  version?: string;
  author?: string;
  dependencies?: Array<{
    python?: string;
    node?: string;
    binary?: string;
    mcp_server?: string;
  }>;
  tags?: string[];
  category?: string;
  /** Hooks 配置（用于 Agent Loop） */
  hooks?: {
    pre_execute?: string;
    post_execute?: string;
    on_error?: string;
    verify?: string;
  };
  /** 触发关键词 */
  triggers?: string[];
  /** 交互式参数定义 */
  parameters?: SkillParameter[];
  /**
   * These three keys are spelled exactly as SKILL.md spells them - they are not
   * Chatless-invented fields. `disable-model-invocation` and `user-invocable` come from
   * the de facto Agent Skills convention (Claude Code); `allowed-tools` is the
   * experimental field in the spec. Chatless reads them only to derive 触发方式 (see
   * `invocation.ts`) and never derives authority from them: in the spec `allowed-tools`
   * means "these tools need no approval", while approval here can only come from policy,
   * the filesystem allowlist and the approval flow (ADR-0004). So it is an author's
   * suggestion, and it grants nothing.
   */
  'disable-model-invocation'?: boolean;
  'user-invocable'?: boolean;
  'allowed-tools'?: string[];
}

/**
 * Who may start a Skill. Derived from the two frontmatter switches and never stored on
 * its own: the content decides it, and the user's enable/disable choice is a separate
 * question.
 *
 * - `model-and-user`: the default. Visible in the index, the model decides when to load
 *   it, and the user may also name it explicitly.
 * - `user-only`: kept out of the model's index (it cannot load it), still selectable in
 *   the conversation's `/` panel.
 * - `model-only`: hidden from the `/` panel, used only when the model judges from the
 *   description that it applies.
 */
export type SkillInvocationPolicy = 'model-and-user' | 'user-only' | 'model-only';

/**
 * Skill 来源/审计信息（用于第三方 skills 治理）
 */
export interface SkillOriginInfo {
  /** 技能来源类型（用于默认信任/执行策略） */
  kind: 'official' | 'third_party' | 'local' | 'unknown';
  /** 关联仓库 URL（如果可用） */
  repoUrl?: string;
}

/**
 * Skill 完整性信息（用于变更检测与审计）
 */
export interface SkillIntegrityInfo {
  /** SKILL.md 的 sha256（hex），用于检测内容变化 */
  skillMdSha256?: string;
  /** 远程仓库/目录的 sha（若远端提供） */
  remoteSha?: string;
}

/**
 * 技能数据模型
 */
export interface Skill {
  /** 唯一标识 (e.g., "computer-use") */
  id: string;
  /** 显示名称 */
  name: string;
  /** 简短描述 (从 SKILL.md frontmatter) */
  description: string;
  /** 版本号 */
  version: string;
  /**
   * 来源。`builtin` 表示随应用打包的技能（#269）：正文在 JS bundle 里，
   * 不在磁盘上，因此没有 path、没有更新通道，也不接受启用/卸载。
   */
  source: 'local' | 'remote' | 'builtin';
  /** 状态 */
  status: SkillStatus;
  /** 本地路径 */
  path?: string;
  /** 远程仓库 URL */
  repoUrl?: string;
  /** 来源/审计信息 */
  origin?: SkillOriginInfo;
  /** 完整性信息 */
  integrity?: SkillIntegrityInfo;
  /** SKILL.md 完整内容 */
  skillMdContent?: string;
  /** 解析出的 action 概览（用于编排/安全策略与 UI 展示） */
  actionCount?: number;
  actionTypes?: SkillActionType[];
  /** 依赖项 */
  dependencies?: SkillDependency[];
  /** 是否启用 */
  enabled: boolean;
  /** 安装时间 */
  installedAt?: number;
  /** 作者 */
  author?: string;
  /** 标签 */
  tags?: string[];
  /** 分类 */
  category?: string;
  /** 错误信息 */
  errorMessage?: string;
  /** Hooks 配置（用于 Agent Loop） */
  hooks?: SkillHooks;
  /** 交互式参数定义 */
  parameters?: SkillParameter[];
  /** 触发关键词 */
  triggers?: string[];
  /** Who may start this Skill (derived from frontmatter; absent = `model-and-user`). */
  invocation?: SkillInvocationPolicy;
}

/**
 * 随应用打包的技能（内置技能，#269）在 bundle 里的那份声明。
 *
 * 一条内置技能就是一个 `SKILL.md` 文本，加上它属于哪些运行平台：随包走的东西没有磁盘目录，
 * 也就没有安装、更新与卸载，平台适用性是它唯一会被问到的问题。
 */
export interface BuiltinSkillSource {
  /** 技能 id，与安装目录名同一个命名空间 */
  id: string;
  /** 这条技能写给哪些运行时；省略表示所有运行时 */
  platforms?: RuntimePlatform[];
  /**
   * `SKILL.md` 原文，含 frontmatter。
   *
   * 它走的是与安装技能同一个解析器，因此解析器的限制也算在这里：frontmatter 里的列表必须写成
   * YAML 块列表（`tags:` 换行 `  - files`），写成一行 `[files, android]` 对它不是列表，
   * 结果就是静悄悄地没有。
   */
  markdown: string;
}

/**
 * 技能过滤选项
 */
export interface SkillFilterOptions {
  /** 搜索关键词 */
  search?: string;
  /** 来源筛选 */
  source?: 'all' | 'local' | 'remote';
  /** 状态筛选 */
  status?: SkillStatus | 'all';
  /** 是否仅显示已启用 */
  enabledOnly?: boolean;
  /** 分类筛选 */
  category?: string;
}

/**
 * 技能安装选项
 */
export interface SkillInstallOptions {
  /** 是否覆盖现有技能 */
  overwrite?: boolean;
  /** 自定义安装路径 */
  targetPath?: string;
}

/**
 * GitHub 仓库技能信息
 */
export interface RemoteSkillInfo {
  /** 技能 ID (目录名) */
  id: string;
  /** 目录路径 */
  path: string;
  /** GitHub content sha（用于粗粒度变更检测） */
  sha?: string;
  /** SKILL.md 的 raw URL */
  skillMdUrl: string;
  /** 仓库 URL */
  repoUrl: string;
  /** SKILL.md 的 download_url（若 API 提供） */
  skillMdDownloadUrl?: string;
  /** 最后更新时间 */
  updatedAt?: string;
}

/**
 * 技能加载器接口
 */
export interface ISkillLoader {
  /** 加载所有技能 */
  loadAll(): Promise<Skill[]>;
  /** 加载单个技能 */
  load(id: string): Promise<Skill | null>;
  /** 刷新技能列表 */
  refresh(): Promise<Skill[]>;
}

/**
 * 技能管理器配置
 */
export interface SkillManagerConfig {
  /** 本地技能目录 */
  localSkillsPath?: string;
  /**
   * 随应用打包的技能清单（默认 `builtin/sources.ts` 那份）。
   *
   * 做成可注入不是为了配置，而是为了让「同名时内置赢、内置没有开关」这些规则能被表驱动地
   * 测试（`skillManagerBuiltins.test.ts`）——一份写死在模块里的常量是测不了的。
   */
  builtinSources?: readonly BuiltinSkillSource[];
  /**
   * 是否启用“远程技能目录/市场（catalog）”功能（默认关闭）。
   *
   * 说明：
   * - 当前产品的技能运行形态始终是“本地文件夹”（ZIP 导入 / Git clone / 手动拷贝）。
   * - 远程 catalog 仅用于“浏览/安装官方仓库技能”的可选能力；关闭后不会请求 GitHub，也不会生成 source="remote" 的条目。
   */
  enableRemoteCatalog?: boolean;
  /** 远程仓库 URL（仅 enableRemoteCatalog=true 时使用） */
  remoteRepoUrl?: string;
  /** 缓存目录 */
  cachePath?: string;
  /** 是否自动检查更新 */
  autoCheckUpdates?: boolean;
}

// ================================
// 渐进式披露 (Progressive Disclosure) 相关类型
// ================================

/**
 * 技能索引条目（用于 System Prompt 注入）
 * 
 * 每个技能仅保留名称和简短描述，约 100 tokens
 * 实现渐进式披露的第一层
 */
export interface SkillIndexEntry {
  /** 技能 ID */
  id: string;
  /** 显示名称 */
  name: string;
  /** 简短描述（给索引用时截到 SKILL_DESCRIPTION_MAX_CHARS） */
  description: string;
  /** 谁能触发（缺席 = 默认两者都可） */
  invocation?: SkillInvocationPolicy;
  /** SKILL.md 总行数（用于按行范围读取） */
  lineCount?: number;
  /** Trigger keywords (keyword matching was deleted; parsing keeps them for now). */
  triggers?: string[];
  /** 分类（可选） */
  category?: string;
}

/**
 * 技能 Hooks（用于 Agent Loop）
 */
export interface SkillHooks {
  /** 执行前运行的命令 */
  pre_execute?: string;
  /** 执行后运行的命令 */
  post_execute?: string;
  /** 错误时运行的命令 */
  on_error?: string;
  /** 验证命令（用于 Agent Loop） */
  verify?: string;
}

/**
 * 扩展的技能数据模型（包含渐进式披露字段）
 */
export interface SkillExtended extends Skill {
  /** 触发关键词列表（用于意图识别） */
  triggers?: string[];
  /** Hooks 配置（用于 Agent Loop） */
  hooks?: SkillHooks;
  /** 使用示例（用于 Few-shot） */
  examples?: SkillExample[];
  /** 使用场景描述 */
  whenToUse?: string;
  /** 注意事项 */
  gotchas?: string[];
}

/**
 * 技能使用示例
 */
export interface SkillExample {
  /** 示例名称 */
  name: string;
  /** 输入描述 */
  input: string;
  /** 输出描述 */
  output: string;
}

// ================================
// 交互式参数 (Interactive Parameters) 相关类型
// ================================

/**
 * 参数类型
 */
export type SkillParameterType = 
  | 'text'        // 单行文本
  | 'textarea'    // 多行文本
  | 'number'      // 数字
  | 'boolean'     // 布尔开关
  | 'select'      // 单选下拉
  | 'multiselect' // 多选
  | 'file'        // 文件选择
  | 'directory';  // 目录选择

/**
 * 参数选项（用于 select/multiselect）
 */
export interface SkillParameterOption {
  /** 选项值 */
  value: string;
  /** 显示标签 */
  label: string;
  /** 选项描述（可选） */
  description?: string;
}

/**
 * 参数验证规则
 */
export interface SkillParameterValidation {
  /** 最小值（number 类型） */
  min?: number;
  /** 最大值（number 类型） */
  max?: number;
  /** 最小长度（text 类型） */
  minLength?: number;
  /** 最大长度（text 类型） */
  maxLength?: number;
  /** 正则表达式（text 类型） */
  pattern?: string;
  /** 验证失败时的错误信息 */
  message?: string;
}

/**
 * 技能参数定义
 */
export interface SkillParameter {
  /** 参数名称（唯一标识） */
  name: string;
  /** 参数类型 */
  type: SkillParameterType;
  /** 显示标签 */
  label: string;
  /** 参数描述 */
  description?: string;
  /** 是否必填 */
  required?: boolean;
  /** 默认值 */
  default?: string | number | boolean | string[];
  /** 占位符文本 */
  placeholder?: string;
  /** 选项列表（用于 select/multiselect） */
  options?: SkillParameterOption[];
  /** 验证规则 */
  validation?: SkillParameterValidation;
  /** 是否在高级选项中显示 */
  advanced?: boolean;
  /** 条件显示（当其他参数满足条件时才显示） */
  showWhen?: {
    parameter: string;
    value: string | number | boolean;
  };
}

/**
 * 技能参数值（运行时）
 */
export type SkillParameterValues = Record<string, string | number | boolean | string[]>;

/**
 * 技能调用上下文（包含参数）
 */
export interface SkillInvocationContext {
  /** 技能 ID */
  skillId: string;
  /** 用户输入的参数值 */
  parameters?: SkillParameterValues;
  /** 用户原始消息内容 */
  userMessage?: string;
  /** 会话 ID */
  conversationId?: string;
}

// ================================
// Skill 动作执行系统 (Action Execution System)
// ================================

/**
 * 动作风险等级
 */
export type SkillRiskLevel = 'safe' | 'low' | 'medium' | 'high' | 'critical';

/**
 * Skill 动作类型
 * 
 * - shell: Shell/PowerShell 命令
 * - script: Python/Node.js 脚本
 * - file: 文件操作
 * - mcp_tool: 委托给 MCP 工具
 * - instruction: 纯指令（AI 自行执行）
 * - composite: 组合动作
 */
export type SkillActionType = 
  | 'shell'
  | 'script'
  | 'file'
  | 'mcp_tool'
  | 'instruction'
  | 'composite';

/**
 * 脚本运行时类型
 */
export type ScriptRuntime = 'python' | 'node' | 'bash' | 'powershell';

/**
 * 文件操作类型
 */
export type FileOperationType = 'read' | 'write' | 'delete' | 'copy' | 'move' | 'exists';

/**
 * 文件操作配置
 */
export interface SkillFileOperation {
  /** 操作类型 */
  type: FileOperationType;
  /** 源路径 */
  path: string;
  /** 文件内容（用于 write） */
  content?: string;
  /** 目标路径（用于 copy/move） */
  destination?: string;
  /** 编码（默认 utf-8） */
  encoding?: string;
}

/**
 * Skill 动作定义
 * 
 * 定义一个可执行的动作，支持多种执行类型
 */
export interface SkillAction {
  /** 动作唯一标识 */
  id: string;
  /** 动作类型 */
  type: SkillActionType;
  /** 动作名称（用于显示） */
  name: string;
  /** 动作描述 */
  description?: string;
  
  // ========== Shell/Script 通用字段 ==========
  /** 要执行的命令 */
  command?: string;
  /** 命令参数 */
  args?: string[];
  /** 工作目录 */
  workingDir?: string;
  /** 环境变量 */
  env?: Record<string, string>;
  /** 执行超时（毫秒） */
  timeout?: number;
  
  // ========== Script 类型专用字段 ==========
  /** 脚本运行时 */
  runtime?: ScriptRuntime;
  /** 脚本文件路径（相对于 skill 目录） */
  scriptPath?: string;
  /** 内联脚本内容 */
  scriptContent?: string;
  
  // ========== File 类型专用字段 ==========
  /** 文件操作配置 */
  fileOperation?: SkillFileOperation;
  
  // ========== MCP 类型专用字段 ==========
  /** MCP 服务器名称 */
  mcpServer?: string;
  /** MCP 工具名称 */
  mcpTool?: string;
  /** MCP 工具参数 */
  mcpArgs?: Record<string, unknown>;
  
  // ========== Instruction 类型专用字段 ==========
  /** 纯指令内容（AI 自行执行） */
  instruction?: string;
  
  // ========== Composite 类型专用字段 ==========
  /** 子动作列表 */
  subActions?: SkillAction[];
  /** 子动作执行模式 */
  executionMode?: 'sequential' | 'parallel';
  
  // ========== 审批和安全配置 ==========
  /** 是否需要用户审批 */
  requiresApproval?: boolean;
  /** 风险等级 */
  riskLevel?: SkillRiskLevel;
  /** 是否可跳过 */
  skippable?: boolean;
  
  // ========== 参数模板 ==========
  /** 支持 {{variable}} 语法的参数模板列表 */
  parameterTemplates?: string[];
  
  // ========== 依赖关系 ==========
  /** 依赖的其他动作 ID 列表 */
  dependsOn?: string[];
}
