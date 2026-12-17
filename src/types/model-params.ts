import { DEFAULT_MAX_OUTPUT_TOKENS } from '@/lib/llm/outputBudget';
import type { ThinkingLevel } from '@/lib/llm/thinkingLevels';

type ParameterValues = {
  number: number;
  int: number;
  boolean: boolean;
  string: string;
  stringArray: string[];
  level: ThinkingLevel;
};

type FieldSpec = {
  [K in keyof ParameterValues]: {
    kind: K;
    value: string;
    flag: string;
    option: string;
    defaultValue: ParameterValues[K] | undefined;
    defaultEnabled: boolean | undefined;
    optional?: true;
    legacyIntent?: false;
    wire?: (value: unknown) => unknown;
  };
}[keyof ParameterValues];

/** One row defines a managed field's flat API, defaults, validation and wire name.
 * Undefined defaults mean absence, notably automatic output length. The three
 * sentinels below represent no wire value, not explicit refusals. */
const fields = [
  {
    value: 'temperature',
    flag: 'enableTemperature',
    option: 'temperature',
    kind: 'number',
    defaultValue: 0.7,
    defaultEnabled: false,
  },
  {
    value: 'maxTokens',
    flag: 'enableMaxTokens',
    option: 'maxTokens',
    kind: 'int',
    defaultValue: DEFAULT_MAX_OUTPUT_TOKENS,
    defaultEnabled: undefined,
  },
  {
    value: 'topP',
    flag: 'enableTopP',
    option: 'topP',
    kind: 'number',
    defaultValue: 1,
    defaultEnabled: false,
  },
  {
    value: 'topK',
    flag: 'enableTopK',
    option: 'topK',
    kind: 'int',
    defaultValue: 0,
    defaultEnabled: false,
  },
  {
    value: 'minP',
    flag: 'enableMinP',
    option: 'minP',
    kind: 'number',
    defaultValue: 0,
    defaultEnabled: false,
  },
  {
    value: 'frequencyPenalty',
    flag: 'enableFrequencyPenalty',
    option: 'frequencyPenalty',
    kind: 'number',
    defaultValue: 0,
    defaultEnabled: false,
  },
  {
    value: 'presencePenalty',
    flag: 'enablePresencePenalty',
    option: 'presencePenalty',
    kind: 'number',
    defaultValue: 0,
    defaultEnabled: false,
  },
  {
    value: 'stopSequences',
    flag: 'enableStopSequences',
    option: 'stop',
    kind: 'stringArray',
    defaultValue: [],
    defaultEnabled: false,
    wire: (value) => (Array.isArray(value) && value.length ? value : undefined),
  },
  {
    value: 'thinking',
    flag: 'enableThinking',
    option: 'thinking',
    kind: 'boolean',
    defaultValue: true,
    defaultEnabled: false,
    optional: true,
  },
  {
    value: 'thinkingLevel',
    flag: 'enableThinkingLevel',
    option: 'thinkingLevel',
    kind: 'level',
    defaultValue: 'auto',
    defaultEnabled: false,
    optional: true,
    legacyIntent: false,
    wire: (value) => (value === 'auto' ? undefined : value),
  },
  {
    value: 'streaming',
    flag: 'enableStreaming',
    option: 'streaming',
    kind: 'boolean',
    defaultValue: true,
    defaultEnabled: true,
    optional: true,
  },
  {
    value: 'format',
    flag: 'enableFormat',
    option: 'format',
    kind: 'string',
    defaultValue: undefined,
    defaultEnabled: undefined,
    optional: true,
    wire: (value) => (value === 'none' ? undefined : value),
  },
] as const satisfies readonly FieldSpec[];

type Field = (typeof fields)[number];
export type ModelParameterFlagRow = Field &
  Pick<FieldSpec, 'wire' | 'legacyIntent'>;
export const MODEL_PARAMETER_FLAGS: readonly ModelParameterFlagRow[] = fields;

type ValuesOf<Rows extends Field> = {
  [Row in Rows as Row['value']]: ParameterValues[Row['kind']];
};

type OptionalField = Extract<Field, { optional: true }>;
export type ModelParameters = ValuesOf<Exclude<Field, OptionalField>> &
  Partial<ValuesOf<OptionalField>> &
  Partial<Record<Field['flag'], boolean>> & {
    /** Local context limit and provider observation are not request parameters. */
    contextWindow?: number;
    observedContextWindow?: number;
    responseFormat?: 'none' | 'json' | 'schema';
    responseFormatSchema?: string;
    advancedOptions?: Record<string, any>;
  };

/** Never fill a patch from defaults: absent controls inherit from the lower scope. */
export type ModelParameterPatch = Partial<ModelParameters>;

const defaults: Record<string, unknown> = {};
for (const row of MODEL_PARAMETER_FLAGS) {
  if (row.defaultValue !== undefined) defaults[row.value] = row.defaultValue;
  if (row.defaultEnabled !== undefined) defaults[row.flag] = row.defaultEnabled;
}
export const DEFAULT_MODEL_PARAMETERS: ModelParameters = {
  ...defaults,
  responseFormat: 'none',
  responseFormatSchema: '',
  advancedOptions: {},
} as ModelParameters;

/** Value name -> its switch, for a UI that edits a value and must pin the choice. */
export const MODEL_FLAG_BY_VALUE: Partial<
  Record<keyof ModelParameters, keyof ModelParameters>
> = Object.fromEntries(
  MODEL_PARAMETER_FLAGS.map(({ flag, value }) => [value, flag]),
);

export interface ModelConfig {
  providerName: string;
  modelId: string;
  parameters: ModelParameters;
  lastUpdated: number;
}

export const MODEL_PARAMETER_LIMITS = {
  temperature: {
    min: 0.0,
    max: 2.0,
    step: 0.1,
    inputMin: 0.0,
    inputMax: 10.0,
  },
  maxTokens: {
    min: 1,
    max: 32768,
    step: 1,
    inputMin: 1,
    inputMax: 1000000,
  },
  contextWindow: {
    min: 2048,
    max: 2000000,
    step: 1024,
    inputMin: 512,
    inputMax: 2000000,
  },
  topP: {
    min: 0.0,
    max: 1.0,
    step: 0.1,
    inputMin: 0.0,
    inputMax: 1.0,
  },
  topK: {
    min: 0,
    max: 200,
    step: 1,
    inputMin: 0,
    inputMax: 10000,
  },
  minP: {
    min: 0.0,
    max: 1.0,
    step: 0.05,
    inputMin: 0.0,
    inputMax: 1.0,
  },
  frequencyPenalty: {
    min: -2.0,
    max: 2.0,
    step: 0.1,
    inputMin: -10.0,
    inputMax: 10.0,
  },
  presencePenalty: {
    min: -2.0,
    max: 2.0,
    step: 0.1,
    inputMin: -10.0,
    inputMax: 10.0,
  },
};
