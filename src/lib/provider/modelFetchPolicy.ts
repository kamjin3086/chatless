/**
 * 拉取模型列表的节流规则。
 *
 * #273 把取列表改成“只在用户要的时候取”：谁调用、什么时候调用由调用方决定，这里
 * 只留下“同一件事别连着干两遍”这一条，免得连点刷新把端点打穿。
 */
export type FetchModelsOptions = {
  ttl?: number;
  /** 忽略节流，立即拉取（手动刷新） */
  force?: boolean;
  /** 距上次拉取不足该间隔则跳过；0 / 缺省表示不节流 */
  minIntervalMs?: number;
};

export function shouldSkipModelFetch(
  lastFetchAt: number | undefined,
  now: number,
  options?: Pick<FetchModelsOptions, 'force' | 'minIntervalMs'>,
): boolean {
  if (options?.force) return false;
  const minIntervalMs = options?.minIntervalMs ?? 0;
  if (minIntervalMs <= 0 || lastFetchAt == null) return false;
  return now - lastFetchAt < minIntervalMs;
}
