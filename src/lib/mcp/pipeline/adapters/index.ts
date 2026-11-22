import { FilesystemAdapter } from './FilesystemAdapter';
import { McpAdapter } from './McpAdapter';
import { ShellExecutorAdapter } from './ShellExecutorAdapter';
import { SkillUnifiedAdapter } from './SkillUnifiedAdapter';
import { ToolsRegistryAdapter } from './ToolsRegistryAdapter';
import { ContributionAdapter } from './ContributionAdapter';
import type { ToolAdapter } from '../ToolAdapter';
import { ToolResultAdapter } from './ToolResultAdapter';
import { AndroidCountdownAdapter } from './AndroidCountdownAdapter';
import { AndroidCountdownAdapter } from './AndroidCountdownAdapter';
import { AndroidDirectoryAdapter } from './AndroidDirectoryAdapter';
import { AndroidDocumentAdapter } from './AndroidDocumentAdapter';
import { AndroidPhotosAdapter } from './AndroidPhotosAdapter';

/**
 * 默认 adapters
 *
 * 注意：Skill 相关适配器已统一为 SkillUnifiedAdapter
 * - 移除了 SkillsToolAdapter (旧的 list_available_skills 等)
 * - 移除了 SkillsFsAdapter (旧的 skills_fs 操作)
 * - 移除了 UserFsAdapter (旧的 user_fs 操作，名单已无人可写)
 * - 合并到 SkillUnifiedAdapter (统一的 skill__* 工具)
 *
 * knowledge 不再静态注册：它经 ContributionAdapter 走贡献自己的
 * loadAdapter 工厂（阶段 3 执行器接线，A05：禁用即 NO_ADAPTER）。
 * system（提示词管理）同理，随第二个试点退出静态列表；web（网络搜索）
 * 随第三个试点退出（用户设置作为可用谓词，不再静态注册）。
 * 位置保持在原处——findAdapter 是首命中语义，顺序即路由。
 */
export function createDefaultAdapters(): ToolAdapter[] {
  return [
    new ToolsRegistryAdapter(),
    new ToolResultAdapter(),
    new SkillUnifiedAdapter(),
    new FilesystemAdapter(),
    new ShellExecutorAdapter(),
    new ContributionAdapter(),
    new AndroidCountdownAdapter(),
    new AndroidDocumentAdapter(),
    new AndroidDirectoryAdapter(),
    new AndroidPhotosAdapter(),
    new McpAdapter(),
  ];
}

export { FilesystemAdapter } from './FilesystemAdapter';
export { McpAdapter } from './McpAdapter';
export { ShellExecutorAdapter } from './ShellExecutorAdapter';
export { SkillUnifiedAdapter } from './SkillUnifiedAdapter';
export { SystemToolAdapter } from './SystemToolAdapter';
export { ToolsRegistryAdapter } from './ToolsRegistryAdapter';
export { WebSearchAdapter } from './WebSearchAdapter';
export { KnowledgeAdapter } from './KnowledgeAdapter';
export { ToolResultAdapter } from './ToolResultAdapter';

// 保留旧导出以兼容可能的外部引用（标记为 deprecated）
/** @deprecated 使用 SkillUnifiedAdapter 代替 */
export { SkillUnifiedAdapter as SkillsToolAdapter } from './SkillUnifiedAdapter';
/** @deprecated 使用 SkillUnifiedAdapter 代替 */
export { SkillUnifiedAdapter as SkillsFsAdapter } from './SkillUnifiedAdapter';
