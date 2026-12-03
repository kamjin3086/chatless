export interface ModelMetadata {
  name: string;
  aliases: string[];
  /** 面向用户展示的名称；如果缺失则回退 name */
  label?: string;
  api_key?: string | null;
  /**
   * Whether the user enabled this model. Filled in by `ModelRepository`; absent
   * means the row came from somewhere that has no say about enablement.
   */
  enabled?: boolean;
}

export interface ProviderMetadata {
  name: string;
  /** 面向用户展示的名称（不作为主键） */
  displayName?: string;
  api_base_url: string;
  requiresApiKey: boolean;
  aliases?: string[];
  icon?: string;
  default_api_key?: string | null;
  models: ModelMetadata[];
} 