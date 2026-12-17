/**
 * #173: the persistence boundary for parameter bags - the one place a stored bag becomes
 * `ModelParameters` and the one place a bag becomes storage JSON. Pure by design: no
 * storage, no service, no UI. Every function here is a fixture-in/fixture-out rule,
 * because these rules are what the migration, the writer and every reader have to agree
 * on byte for byte (the #144 split happened exactly where two readers disagreed).
 *
 * The representation is the one #140 settled on, per record:
 *
 * ```
 * { schemaVersion: 2,
 *   parameters: { [valueField]: { mode: 'set', value } | { mode: 'omit' } },
 *   remembered?: { [valueField]: value },
 *   ...non-switch metadata kept as written }
 * ```
 *
 * - key absent = inherit;
 * - `{mode: 'set', value}` = override, including `false`, `0` and a value that equals
 *   the default;
 * - `{mode: 'omit'}` = block the inherited emission (#140's trap: a stored "off" with a
 *   value still present maps to "do not send", never to "inherit");
 * - `remembered` holds the values of controls that are off or were never chosen. A
 *   remembered value is never an override: no reader turns one back into a choice.
 *
 * Invalid overrides are not persisted. A set always has a value.
 */
import {
  DEFAULT_MODEL_PARAMETERS,
  MODEL_PARAMETER_FLAGS,
  MODEL_PARAMETER_LIMITS,
} from '@/types/model-params';
import type {
  ModelParameterFlagRow,
  ModelParameterPatch,
  ModelParameters,
} from '@/types/model-params';
import { THINKING_LEVELS } from './llm/thinkingLevels';

/** The only version this code writes. Anything else numeric is a future version. */
export const PARAMETER_BAG_SCHEMA_VERSION = 2;

export type SparseParameterEntry =
  | { mode: 'set'; value: unknown }
  | { mode: 'omit' };

export interface StoredParameterBag {
  schemaVersion: typeof PARAMETER_BAG_SCHEMA_VERSION;
  /** One entry per pair the bag speaks about; a key absent here means inherit. */
  parameters: Record<string, SparseParameterEntry>;
  /**
   * Values of disabled or never-chosen controls. Optional, and never an override: the
   * read path puts one back beside its flag (or alone, when there is no flag) so a screen
   * shows what the store held, and no consumer reads it as a choice.
   */
  remembered?: Record<string, unknown>;
  // Non-switch metadata, preserved separately (#140: context limits, structured output
  // and advanced options are not switch/value pairs and never travel through the map).
  contextWindow?: number;
  observedContextWindow?: number;
  responseFormat?: 'none' | 'json' | 'schema';
  responseFormatSchema?: string;
  advancedOptions?: Record<string, any>;
}

type FieldShape =
  | { kind: 'number' }
  | { kind: 'int' }
  | { kind: 'boolean' }
  | { kind: 'string' }
  | { kind: 'enum'; allowed: readonly string[] }
  | { kind: 'stringArray' }
  | { kind: 'object' };

/**
 * Every field a parameter bag may carry and what a trustworthy value looks like.
 *
 * The bag is JSON written by older versions of this app and edited by hand often enough to
 * be worth expecting the unexpected. Without this table a stored `"0.7"`, a `null` array or
 * a temperature of 99 went straight through to a request, and one of those shapes reached a
 * user as a crash (#137). The type is what keeps this table honest: a field added to
 * `ModelParameters` without a row here does not compile, so there is no such thing as a
 * parameter this table has simply never heard of.
 */
const PARAM_FIELDS: Record<keyof ModelParameters, FieldShape> = {
  temperature: { kind: 'number' },
  maxTokens: { kind: 'int' },
  contextWindow: { kind: 'int' },
  observedContextWindow: { kind: 'int' },
  topP: { kind: 'number' },
  topK: { kind: 'int' },
  minP: { kind: 'number' },
  frequencyPenalty: { kind: 'number' },
  presencePenalty: { kind: 'number' },
  stopSequences: { kind: 'stringArray' },
  thinking: { kind: 'boolean' },
  thinkingLevel: { kind: 'enum', allowed: THINKING_LEVELS },
  streaming: { kind: 'boolean' },
  format: { kind: 'string' },
  responseFormat: { kind: 'enum', allowed: ['none', 'json', 'schema'] },
  responseFormatSchema: { kind: 'string' },
  advancedOptions: { kind: 'object' },
  enableTemperature: { kind: 'boolean' },
  enableMaxTokens: { kind: 'boolean' },
  enableTopP: { kind: 'boolean' },
  enableTopK: { kind: 'boolean' },
  enableMinP: { kind: 'boolean' },
  enableFrequencyPenalty: { kind: 'boolean' },
  enablePresencePenalty: { kind: 'boolean' },
  enableStopSequences: { kind: 'boolean' },
  enableThinking: { kind: 'boolean' },
  enableThinkingLevel: { kind: 'boolean' },
  enableStreaming: { kind: 'boolean' },
  enableFormat: { kind: 'boolean' },
};

const RESPONSE_FORMATS = ['none', 'json', 'schema'] as const;

/** Value field name -> its flag/value/option row, for decoding a stored entry. */
const ROW_BY_VALUE_KEY: ReadonlyMap<string, ModelParameterFlagRow> = new Map(
  MODEL_PARAMETER_FLAGS.map((row) => [row.value as string, row]),
);

function cleanNumber(raw: number, key: string): number {
  const limits = (
    MODEL_PARAMETER_LIMITS as Record<string, Partial<ModelParameters>>
  )[key] as
    | { min?: number; max?: number; inputMin?: number; inputMax?: number }
    | undefined;
  const low = limits?.inputMin ?? limits?.min;
  const high = limits?.inputMax ?? limits?.max;
  let value = raw;
  if (low !== undefined && value < low) value = low;
  if (high !== undefined && value > high) value = high;
  return value;
}

function cleanValue(raw: unknown, shape: FieldShape, key: string): unknown {
  switch (shape.kind) {
    case 'number':
      return typeof raw === 'number' && Number.isFinite(raw)
        ? cleanNumber(raw, key)
        : undefined;
    case 'int':
      return typeof raw === 'number' && Number.isFinite(raw)
        ? Math.round(cleanNumber(raw, key))
        : undefined;
    case 'boolean':
      return typeof raw === 'boolean' ? raw : undefined;
    case 'string':
      return typeof raw === 'string' ? raw : undefined;
    case 'enum':
      return shape.allowed.includes(raw as string) ? raw : undefined;
    case 'stringArray':
      return Array.isArray(raw)
        ? raw.filter((x) => typeof x === 'string')
        : undefined;
    case 'object':
      return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? raw
        : undefined;
  }
}

/**
 * Clean one scope's bag without completing it.
 *
 * A session that never mentioned stop sequences must keep not mentioning it: `auto` and
 * "this scope has no opinion" are carried by absence, and filling the gaps would make the
 * session appear to have chosen every model default. Untrustworthy values are dropped,
 * which is the same as never having chosen them.
 */
export function sanitizeParameterPatch(raw: unknown): ModelParameterPatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const patch: ModelParameterPatch = {};
  for (const [key, shape] of Object.entries(PARAM_FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = cleanValue(source[key], shape, key);
    if (value === undefined) continue;
    (patch as Record<string, unknown>)[key] = value;
  }
  return patch;
}

/**
 * A bag stored before the switches existed has a value but no `enableX`. The old send path
 * read that value as a choice when it differed from the default; the strict model rule
 * requires the switch, so infer it here rather than silently dropping a setting the user
 * once made. Equal-to-default values stay switch-less: the old path did not send those and
 * the new path must not start.
 *
 * `thinking`/`thinkingLevel` are deliberately skipped: `migrateLegacyThinkingBoolean` owns
 * their translation, and a second opinion here would compete with it.
 */
export function normalizeLegacyModelFlags(
  params: ModelParameters,
): ModelParameters {
  const next = { ...params } as unknown as Record<string, unknown>;
  const source = params as unknown as Record<string, unknown>;
  for (const { flag, value: key } of MODEL_PARAMETER_FLAGS) {
    if (flag in source) continue;
    if (flag === 'enableThinking' || flag === 'enableThinkingLevel') continue;
    const value = source[key];
    if (value === undefined) continue;

    if (key === 'maxTokens') {
      if (value !== DEFAULT_MODEL_PARAMETERS.maxTokens) next[flag] = true;
      continue;
    }
    if (key === 'format') {
      // format was previewed but never assembled before this change; a stored format is
      // a value the user set, and the new assembly is what lets it travel. Only a provider
      // whose row declares format uses it; the others drop it at the wire boundary.
      if (typeof value === 'string' && value !== 'none') next[flag] = true;
      continue;
    }
    if (key === 'stopSequences') {
      if (Array.isArray(value) && value.length > 0) next[flag] = true;
      continue;
    }
    if (value !== DEFAULT_MODEL_PARAMETERS[key]) next[flag] = true;
  }
  return next as unknown as ModelParameters;
}

/** True for any record carrying a numeric `schemaVersion`; unversioned means legacy. */
export function isVersionedParameterBag(raw: unknown): boolean {
  return (
    !!raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).schemaVersion === 'number'
  );
}

/**
 * True for a version this code cannot represent. Such a record is never decoded, never
 * migrated and never overwritten: guessing at a future shape would hide data, and writing
 * over it would destroy it.
 */
export function isUnknownVersionParameterBag(raw: unknown): boolean {
  return (
    !!raw &&
    typeof raw === 'object' &&
    Object.prototype.hasOwnProperty.call(raw, 'schemaVersion') &&
    (raw as { schemaVersion: unknown }).schemaVersion !==
      PARAMETER_BAG_SCHEMA_VERSION
  );
}

function copyMetadata(
  source: Record<string, unknown>,
  bag: StoredParameterBag,
): void {
  const contextWindow = cleanValue(
    source.contextWindow,
    PARAM_FIELDS.contextWindow,
    'contextWindow',
  );
  if (contextWindow !== undefined) bag.contextWindow = contextWindow as number;
  const observedContextWindow = cleanValue(
    source.observedContextWindow,
    PARAM_FIELDS.observedContextWindow,
    'observedContextWindow',
  );
  if (observedContextWindow !== undefined) {
    bag.observedContextWindow = observedContextWindow as number;
  }
  const responseFormat = cleanValue(
    source.responseFormat,
    { kind: 'enum', allowed: RESPONSE_FORMATS },
    'responseFormat',
  );
  if (responseFormat !== undefined) {
    bag.responseFormat = responseFormat as StoredParameterBag['responseFormat'];
  }
  const responseFormatSchema = cleanValue(
    source.responseFormatSchema,
    PARAM_FIELDS.responseFormatSchema,
    'responseFormatSchema',
  );
  if (responseFormatSchema !== undefined) {
    bag.responseFormatSchema = responseFormatSchema as string;
  }
  const advancedOptions = cleanValue(
    source.advancedOptions,
    PARAM_FIELDS.advancedOptions,
    'advancedOptions',
  );
  if (advancedOptions !== undefined) {
    bag.advancedOptions = advancedOptions as Record<string, any>;
  }
}

/**
 * Encode one flat bag as the versioned record.
 *
 * The flag says what the record means; nothing is inferred from a value's equality with a
 * default (#140: "new writes never infer intent from equality with defaults"). An explicit
 * on is a set even when the value equals the default; an explicit off is an omit even when
 * a value remains (the value moves to `remembered`); a value with no switch is remembered
 * and stays no one's choice. The thinking pair gets no inference at all: its translation
 * is provider-dependent and happens per read (model) or per send (session).
 */
export function encodeParameterBag(flat: unknown): StoredParameterBag | null {
  if (!flat || typeof flat !== 'object' || Array.isArray(flat)) return null;
  const source = flat as Record<string, unknown>;
  const parameters: Record<string, SparseParameterEntry> = {};
  const remembered: Record<string, unknown> = {};
  for (const row of MODEL_PARAMETER_FLAGS) {
    const flag = source[row.flag as string];
    const value = cleanValue(
      source[row.value as string],
      PARAM_FIELDS[row.value],
      row.value as string,
    );
    if (flag === true) {
      if (value !== undefined) parameters[row.value] = { mode: 'set', value };
    } else if (flag === false) {
      parameters[row.value] = { mode: 'omit' };
      if (value !== undefined) remembered[row.value] = value;
    } else if (value !== undefined) {
      remembered[row.value] = value;
    }
  }
  const bag: StoredParameterBag = {
    schemaVersion: PARAMETER_BAG_SCHEMA_VERSION,
    parameters,
  };
  if (Object.keys(remembered).length > 0) bag.remembered = remembered;
  copyMetadata(source, bag);
  return bag;
}

/**
 * Clean a stored record down to what can be trusted, or null when it is not a version-2
 * record at all. Drop an invalid entry as a unit, never invent a value.
 * This is the read path's sanitizer - the write path uses it to validate
 * before write-back, so a malformed record is never written through or written over by
 * guesswork.
 */
export function validateStoredParameterBag(
  raw: unknown,
): StoredParameterBag | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  if (source.schemaVersion !== PARAMETER_BAG_SCHEMA_VERSION) return null;
  const bag: StoredParameterBag = {
    schemaVersion: PARAMETER_BAG_SCHEMA_VERSION,
    parameters: {},
  };
  const parameters = source.parameters;
  if (
    parameters &&
    typeof parameters === 'object' &&
    !Array.isArray(parameters)
  ) {
    for (const [key, entry] of Object.entries(
      parameters as Record<string, unknown>,
    )) {
      const row = ROW_BY_VALUE_KEY.get(key);
      if (!row || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
        continue;
      }
      const candidate = entry as Record<string, unknown>;
      if (candidate.mode === 'omit') {
        bag.parameters[key] = { mode: 'omit' };
      } else if (candidate.mode === 'set') {
        const value =
          'value' in candidate
            ? cleanValue(
                candidate.value,
                PARAM_FIELDS[row.value],
                row.value as string,
              )
            : undefined;
        if (value !== undefined) bag.parameters[key] = { mode: 'set', value };
      }
    }
  }
  const remembered = source.remembered;
  if (
    remembered &&
    typeof remembered === 'object' &&
    !Array.isArray(remembered)
  ) {
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(
      remembered as Record<string, unknown>,
    )) {
      const row = ROW_BY_VALUE_KEY.get(key);
      if (!row) continue;
      const cleanedValue = cleanValue(
        value,
        PARAM_FIELDS[row.value],
        row.value as string,
      );
      if (cleanedValue !== undefined) cleaned[key] = cleanedValue;
    }
    if (Object.keys(cleaned).length > 0) bag.remembered = cleaned;
  }
  copyMetadata(source, bag);
  return bag;
}

/**
 * Decode a versioned record back to the flat shape every existing consumer reads.
 *
 * `set` becomes the flag plus its value; `omit`
 * becomes the off flag, with the remembered value beside it where one was stored - the
 * shape the pre-v2 bags had, which no consumer reads as a choice. A remembered value with
 * no entry becomes the value alone: what the store held, with no switch invented for it.
 */
export function decodeParameterBag(
  bag: StoredParameterBag,
  scope?: 'model' | 'session',
): ModelParameters {
  const flat: Record<string, unknown> = {};
  const parameters =
    bag.parameters && typeof bag.parameters === 'object' ? bag.parameters : {};
  const remembered =
    bag.remembered && typeof bag.remembered === 'object' ? bag.remembered : {};
  for (const [key, entry] of Object.entries(parameters)) {
    const row = ROW_BY_VALUE_KEY.get(key);
    if (!row || !entry || typeof entry !== 'object') continue;
    if (entry.mode === 'set') {
      flat[row.flag as string] = true;
      if ('value' in entry && entry.value !== undefined) {
        const value = cleanValue(
          entry.value,
          PARAM_FIELDS[row.value],
          row.value as string,
        );
        if (value !== undefined) flat[row.value as string] = value;
      }
    } else if (entry.mode === 'omit') {
      flat[row.flag as string] = false;
      const rememberedValue = cleanValue(
        remembered[key],
        PARAM_FIELDS[row.value],
        row.value as string,
      );
      if (rememberedValue !== undefined)
        flat[row.value as string] = rememberedValue;
    }
  }
  for (const [key, value] of Object.entries(remembered)) {
    const row = ROW_BY_VALUE_KEY.get(key);
    if (!row || parameters[key]) continue;
    // Old session assembly interprets a bare non-default as an override. Do not
    // expose an orphaned editing value to that compatibility path.
    if (scope === 'session' && value !== DEFAULT_MODEL_PARAMETERS[row.value])
      continue;
    const cleaned = cleanValue(
      value,
      PARAM_FIELDS[row.value],
      row.value as string,
    );
    if (cleaned !== undefined) flat[row.value as string] = cleaned;
  }
  if (typeof bag.contextWindow === 'number') {
    flat.contextWindow = bag.contextWindow;
  }
  if (typeof bag.observedContextWindow === 'number') {
    flat.observedContextWindow = bag.observedContextWindow;
  }
  if (
    bag.responseFormat === 'none' ||
    bag.responseFormat === 'json' ||
    bag.responseFormat === 'schema'
  ) {
    flat.responseFormat = bag.responseFormat;
  }
  if (typeof bag.responseFormatSchema === 'string') {
    flat.responseFormatSchema = bag.responseFormatSchema;
  }
  if (
    bag.advancedOptions &&
    typeof bag.advancedOptions === 'object' &&
    !Array.isArray(bag.advancedOptions)
  ) {
    flat.advancedOptions = bag.advancedOptions;
  }
  return flat as unknown as ModelParameters;
}
