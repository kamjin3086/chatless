/**
 * 工具注册表 - 分层工具管理
 * 
 * 设计原则：Tool 越少，AI 越聪明
 * 
 * 分层架构：
 * 1. 核心层（core）：始终注入，精简到最小
 * 2. 能力组（groups）：按意图检测动态注入
 * 3. 发现机制：AI 通过 tools__search 分页搜索完整目录，匹配组在下一步生效
 */

import type { McpTool } from '@/lib/mcp/McpClient';
import { isAndroidTauri } from '@/lib/utils/runtimePlatform';
import { ANDROID_COUNTDOWN_SERVER, ANDROID_COUNTDOWN_TOOL } from './androidCountdown';
import { ANDROID_DIRECTORY_SERVER, ANDROID_DIRECTORY_TOOL } from './androidDirectory';
import { ANDROID_DOCUMENT_SERVER, ANDROID_DOCUMENT_TOOLS } from './androidDocument';
import { ANDROID_PHOTOS_SERVER, ANDROID_PHOTOS_TOOL } from './androidPhotos';
import { FILESYSTEM_SERVER_NAME, FILESYSTEM_TOOLS } from './filesystem';
import { SHELL_EXECUTOR_SERVER_NAME, SHELL_EXECUTOR_TOOLS } from './shellExecutor';
import { SKILL_SERVER_NAME, SKILL_UNIFIED_TOOLS } from './skillUnifiedTools';
import { TOOL_RESULT_SERVER_NAME, TOOL_RESULT_TOOLS } from './toolResult';

// ============ 工具组定义 ============

export type ToolGroupId = 
  | 'core'      // 核心：始终加载（fs + shell + web）
  | 'skill'     // 技能系统
  | 'knowledge'; // 知识库（会话挂载 KB + Agent 模式）

export interface ToolGroup {
  id: ToolGroupId;
  name: string;
  description: string;
  /** 该组包含的工具 */
  tools: Array<{
    server: string;
    tool: McpTool;
  }>;
}

// ============ 核心工具（始终注入） ============

// 文件工具：全部纳入 core（避免 fs vs fs_extra 的决策复杂度）
const CORE_FS_TOOLS = FILESYSTEM_TOOLS;

// Shell 工具：高频使用，纳入 core（避免每次都要 load shell 组）
const CORE_SHELL_TOOLS = SHELL_EXECUTOR_TOOLS;

// Web 工具已迁出 core：经 web_search 贡献接入（用户设置作为可用谓词，
// 开关关=下一步消失；执行路由不查可用性，迟到调用仍到适配器自己的错误）。

// ============ 工具组注册表 ============

export const TOOL_GROUPS: ToolGroup[] = [
  {
    id: 'core',
    name: 'Core tools',
    description: 'File operations + command execution',
    tools: [
      ...CORE_FS_TOOLS.map(t => ({ server: FILESYSTEM_SERVER_NAME, tool: t })),
      ...CORE_SHELL_TOOLS.map(t => ({ server: SHELL_EXECUTOR_SERVER_NAME, tool: t })),
      ...TOOL_RESULT_TOOLS.map(t => ({ server: TOOL_RESULT_SERVER_NAME, tool: t })),
    ],
  },
  {
    id: 'skill',
    name: 'Skills',
    description: 'Querying skills and working with skill resources',
    tools: SKILL_UNIFIED_TOOLS.map(t => ({ server: SKILL_SERVER_NAME, tool: t })),
  },
];

// ============ 工具发现工具定义 ============

export const TOOLS_DISCOVER_SERVER_NAME = 'tools';

export const TOOLS_SEARCH_TOOL: McpTool = {
  name: 'search',
  description: 'Search the complete tool catalog by name or description. Matching capability groups become available in the next model step.',
  input_schema: {
    schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Tool or capability keywords.' },
        cursor: { type: 'number', description: 'Zero-based result offset.' },
        limit: { type: 'number', description: 'Maximum results (default 20, max 50).' },
      },
      required: ['query'],
    },
  },
};

export const TOOLS_REGISTRY_TOOLS: McpTool[] = [
  TOOLS_SEARCH_TOOL,
];

/**
 * 获取指定组的工具列表
 */
export function getToolsForGroup(
  groupId: string,
  availability: {
    androidDocumentAvailable?: boolean;
    androidDirectoryAvailable?: boolean;
    androidPhotosAvailable?: boolean;
  } = {},
): Array<{ server: string; tool: McpTool }> {
  const tools = TOOL_GROUPS.find(g => g.id === groupId)?.tools || [];
  return groupId === 'core' && isAndroidTauri()
    ? [
        ...tools,
        { server: ANDROID_COUNTDOWN_SERVER, tool: ANDROID_COUNTDOWN_TOOL },
        ...(availability.androidDocumentAvailable ? ANDROID_DOCUMENT_TOOLS.map((tool) => ({ server: ANDROID_DOCUMENT_SERVER, tool })) : []),
        ...(availability.androidDirectoryAvailable ? [{ server: ANDROID_DIRECTORY_SERVER, tool: ANDROID_DIRECTORY_TOOL }] : []),
        ...(availability.androidPhotosAvailable ? [{ server: ANDROID_PHOTOS_SERVER, tool: ANDROID_PHOTOS_TOOL }] : []),
      ]
    : tools;
}

