/**
 * 工具调用内容清理工具
 * 
 * ## 重构说明
 * 
 * 此模块现在委托给 `@/lib/mcp/toolInstruction` 模块，
 * 使用统一的 Pipeline 架构进行处理。
 * 
 * 负责从消息内容中移除工具调用指令，确保用户只看到工具卡片而不是原始指令
 */

import { SCRIPT_SERVER, SCRIPT_RUN_TOOL } from '@/lib/mcp/nativeTools/androidScript';
import { SKILL_SERVER_NAME, SKILL_USAGE_TOOLS } from '@/lib/mcp/nativeTools/skillUnifiedTools';
import {
  filterForDisplay,
  filterForPersist,
} from "../mcp/toolInstruction";


/**
 * 清理文本中的所有工具调用指令
 * 
 * @param text 要清理的文本
 * @returns 清理后的文本
 */
export function cleanToolCallInstructions(text: string): string {
  if (!text) return '';
  const cleaned = filterForPersist(text);

  return cleaned;
}

/**
 * 清理文本中的工具调用指令（用于 UI 显示/流式输出）
 *
 * 与 cleanToolCallInstructions（persist）不同：
 * - display 模式会额外清理流式输出时的“半截标签尾巴”（如 "<use_mcp_tool"）
 */
export function cleanToolCallInstructionsForDisplay(text: string): string {
  if (!text) return '';
  const cleaned = filterForDisplay(text);

  return cleaned;
}

type TextToolCall = { server: string; tool: string; args?: Record<string, unknown> };

// Some prompt models copy the advertised server__tool into the separate tool
// field. Normalize only exact, known pairs before deduplication and policy checks.
// Never redirect a mismatched server or rename a third-party MCP operation.
export function normalizeTextCall({ server, tool, args }: TextToolCall): TextToolCall {
  if (server === SKILL_SERVER_NAME) {
    const known = SKILL_USAGE_TOOLS.find(entry => tool === `${server}__${entry.name}`);
    if (known) tool = known.name;
  }
  if (server === SCRIPT_SERVER) {
    if (tool === `${server}__${SCRIPT_RUN_TOOL}`) tool = SCRIPT_RUN_TOOL;
    if (tool === SCRIPT_RUN_TOOL && args && typeof args.code === 'string' && !('source' in args)) {
      const { code, ...rest } = args;
      args = { ...rest, source: code };
    }
  }
  return { server, tool, args };
}


/**
 * 创建工具调用卡片标记
 * 
 * @param cardId 卡片唯一标识
 * @param server 服务器名称
 * @param tool 工具名称
 * @param args 工具参数
 * @param messageId 消息ID
 * @returns JSON 字符串标记
 */
export function createToolCardMarker(
  cardId: string,
  server: string,
  tool: string,
  args: Record<string, unknown> | undefined,
  messageId: string
): string {
  return JSON.stringify({
    __tool_call_card__: {
      id: cardId,
      server,
      tool,
      status: 'running' as const,
      args: args || {},
      messageId
    }
  });
}
