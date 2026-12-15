import type { ModelMetadata } from '@/lib/metadata/types';

/** Per provider, how many models are on and how many the endpoint is known for. */
export type ModelEnablementCounts = Record<
  string,
  { enabled: number; total: number }
>;

type CountTranslate = (key: 'modelEnablement.panel.count') => string;

/** The title count, `已启用 n / 共 m`: ticked first, then what is in view. */
export function formatModelEnablementCount(
  t: CountTranslate,
  enabled: number,
  total: number,
): string {
  return t('modelEnablement.panel.count')
    .replace('{0}', String(enabled))
    .replace('{1}', String(total));
}

/**
 * One row list counted the way the panel counts it: a row is on when its
 * effective flag says so, and absence is no decision.
 */
export function countEnablement(models: readonly ModelMetadata[]): {
  enabled: number;
  total: number;
} {
  return {
    enabled: models.filter((model) => model.enabled === true).length,
    total: models.length,
  };
}

/**
 * The count row of one provider group: the map's entry when the chooser built
 * one for the provider, and the provider's own rows counted when it did not.
 * For the two chooser fallbacks only - settings counts the full live rows
 * itself and never comes here.
 */
export function enablementCountFor(
  counts: ModelEnablementCounts | undefined,
  provider: { name: string; models: readonly ModelMetadata[] },
): { enabled: number; total: number } {
  return counts?.[provider.name] ?? countEnablement(provider.models);
}
