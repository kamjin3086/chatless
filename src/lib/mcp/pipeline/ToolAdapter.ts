import type { ToolInvocation } from './ToolInvocation';

/**
 * ToolAdapter 只负责“执行”并返回结果，不负责 UI/卡片/follow-up。
 * 这些副作用统一由 ToolExecutionPipeline 处理。
 */
export interface ToolAdapter {
  readonly server: string;
  canHandle(invocation: ToolInvocation): boolean;
  execute(invocation: ToolInvocation): Promise<unknown>;
  /**
   * Optional: this adapter's own native execution deadline (ms) for the call,
   * when the backend enforces one (the shell hands its timeout to the sandbox,
   * which kills the process tree there). The pipeline's outer guard waits this
   * long plus a grace margin so the native kill lands before the guard would
   * report an unknown effect. Omitted, or a non-positive value, means "no
   * native deadline": the run-settings tool timeout applies instead.
   */
  executionDeadlineMs?(invocation: ToolInvocation): number | Promise<number | undefined>;
  /**
   * Optional: stop this adapter's in-flight native work when the run is
   * stopped. The pipeline calls it on abort so a stopped message cannot
   * leave background work running (#324: a stopped script must not finish).
   * Adapters without it are unaffected.
   */
  cancelRunning?(invocation: ToolInvocation): void | Promise<void>;
}

