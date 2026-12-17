import { migrateLegacyThinkingBoolean } from '@/lib/chat/thinkingScope';
import {
  decodeParameterBag,
  encodeParameterBag,
  isUnknownVersionParameterBag,
  isVersionedParameterBag,
  normalizeLegacyModelFlags,
  PARAMETER_BAG_SCHEMA_VERSION,
  sanitizeParameterPatch,
  validateStoredParameterBag,
} from './parameterBagCodec';
import type { StoredParameterBag } from './parameterBagCodec';
import {
  DEFAULT_MODEL_PARAMETERS,
  MODEL_PARAMETER_FLAGS,
} from '@/types/model-params';
import type {
  ModelParameterPatch,
  ModelParameters,
} from '@/types/model-params';
import { resolveOutputBudget } from './llm/outputBudget';
import { specializedStorage } from './storage';

// The sanitizer belongs to the storage boundary now (#173); it is re-exported from here
// because callers have always imported it from this module.
export { sanitizeParameterPatch } from './parameterBagCodec';

/**
 * #173: one migration seam for every storage consumer of a parameter bag. The typed model
 * reader, the session reader and both guarded writers all decode or migrate here, so the
 * representation decision exists exactly once in the codebase and the raw reader, the
 * dialogs and the send path cannot drift apart over what a stored bag means.
 *
 * Saves, migration write-backs and explicit removes share one per-key lock, so a save or
 * a remove cannot land between a migration's read and its write, and a record from a
 * version this code does not know is neither decoded nor overwritten.
 */
const bagWriteLocks = new Map<string, Promise<unknown>>();

/**
 * A real per-key mutex: every task waits for the one registered before it to settle, so
 * two saves - or a save and a remove - cannot interleave even when they arrive in the
 * same tick. The queue entry never rejects: a failed task must not poison the tasks
 * behind it.
 */
function withParameterBagLock<T>(
  key: string,
  task: () => Promise<T>,
): Promise<T> {
  const previous = bagWriteLocks.get(key) ?? Promise.resolve();
  const result = previous.then(() => task());
  const queued = result.then(
    () => undefined,
    () => undefined,
  );
  bagWriteLocks.set(key, queued);
  void queued.then(() => {
    if (bagWriteLocks.get(key) === queued) bagWriteLocks.delete(key);
  });
  return result;
}

/**
 * The store's explicit `false` from a save, write-back or remove is a failed operation
 * and must never look like a success. `undefined` - what an older fixture mock answers -
 * is not a failure this code can act on, so only the explicit `false` is refused.
 */
function assertWriteSucceeded(result: unknown, action: string): void {
  if (result === false) {
    throw new Error(`${action}失败：存储拒绝该操作`);
  }
}

/**
 * True for a version-2 record that does not hold the shape it claims: no `parameters`
 * map at all, or an entry that is not a `{mode, value?}` object. A save would destroy
 * data a later reader might still represent, so it is refused the same way an unknown
 * version is (#173). An untrustworthy *value* inside an otherwise well-formed entry is
 * not malformation - the read path sanitizes it, and a save may replace the record.
 */
function isMalformedVersionedParameterBag(raw: unknown): boolean {
  if (!isVersionedParameterBag(raw)) return false;
  const source = raw as Record<string, unknown>;
  if (source.schemaVersion !== PARAMETER_BAG_SCHEMA_VERSION) return false;
  const parameters = source.parameters;
  if (
    !parameters ||
    typeof parameters !== 'object' ||
    Array.isArray(parameters)
  ) {
    return true;
  }
  // Sanitizing may recover a usable subset for display, but saving over a
  // record with unrecognized entries would silently discard them.
  const clean = validateStoredParameterBag(raw);
  if (
    !clean ||
    Object.keys(parameters).length !== Object.keys(clean.parameters).length
  )
    return true;
  const remembered = source.remembered;
  return (
    remembered !== undefined &&
    (!remembered ||
      typeof remembered !== 'object' ||
      Array.isArray(remembered) ||
      Object.keys(remembered).length !==
        Object.keys(clean.remembered ?? {}).length)
  );
}

/**
 * Whether a legacy record's migration may be written back (#173). The write-back upgrades
 * a record that is still a legacy bag; it must never manufacture one:
 * - a primitive or an array is not a bag at all - an empty v2 record written over it
 *   would be a stored bag that never existed;
 * - a legacy object whose every value was untrustworthy sanitizes to nothing, and an
 *   empty v2 record written over it would launder the garbage into a well-formed empty
 *   bag;
 * - an empty legacy object is a real (if empty) bag: its empty v2 record is exactly
 *   what it always was, so it migrates.
 */
function legacyMigrationIsWritable(
  raw: unknown,
  record: StoredParameterBag,
): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (Object.keys(raw as Record<string, unknown>).length === 0) return true;
  if (Object.keys(record.parameters).length > 0) return true;
  if (record.remembered && Object.keys(record.remembered).length > 0) {
    return true;
  }
  return (
    record.contextWindow !== undefined ||
    record.observedContextWindow !== undefined ||
    record.responseFormat !== undefined ||
    record.responseFormatSchema !== undefined ||
    record.advancedOptions !== undefined
  );
}

/**
 * Whether the store still holds the exact record a migration read (#173). A record that
 * was cleared, replaced by a different legacy bag or migrated by someone else must not
 * receive this migration's output. JSON comparison is enough for store-shaped values
 * and fails safe: anything not comparable counts as changed, so nothing is written over
 * it.
 */
function sameStoredRecord(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * The one decode/migrate path every bag read goes through. Returns the flat bag existing
 * consumers read, or null when the store has nothing this code can trust for it.
 *
 * - nothing stored: null, never a defaulted bag;
 * - a versioned record: decoded, and never written again (re-reading v2 is a no-op);
 * - a version this code does not know: null - not decoded, not migrated, not replaced;
 * - a primitive or an array: null - not a bag, and never written into an empty one;
 * - unversioned (legacy): migrated in memory, and the new shape is written back once,
 *   only while the record is still the one that was migrated. A failed or skipped
 *   write-back leaves the legacy record in place and the next read migrates again; the
 *   read itself still answers with the migrated bag, never with defaults.
 *
 * The whole read -> migrate -> write pipeline runs under the one per-key lock, and the
 * write-back only fires while the store still holds the exact record that was read, so a
 * stale read can neither resurrect a cleared record nor replace a changed legacy one.
 */
async function readStoredParameterBag(args: {
  scope: 'model' | 'session';
  lockKey: string;
  read: () => Promise<unknown>;
  writeBack: (record: StoredParameterBag) => Promise<void>;
}): Promise<ModelParameters | null> {
  return withParameterBagLock(args.lockKey, async () => {
    let raw: unknown;
    try {
      raw = await args.read();
    } catch (error) {
      console.error('读取参数存储失败:', error);
      return null;
    }
    if (raw === null || raw === undefined) return null;
    if (isUnknownVersionParameterBag(raw)) return null;
    if (isVersionedParameterBag(raw)) {
      const bag = validateStoredParameterBag(raw);
      return bag ? decodeParameterBag(bag, args.scope) : null;
    }
    // Unversioned means legacy - but a primitive or an array is not a legacy bag: there
    // is nothing to migrate, and an empty v2 record written over it would fabricate a
    // stored bag that never existed.
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const sanitized = sanitizeParameterPatch(raw) as ModelParameters;
    // A broken legacy pair cannot be represented as a valid set. Serve the
    // historical sanitized view without replacing its source on disk.
    const invalidPair = MODEL_PARAMETER_FLAGS.some(
      ({ flag, value }) =>
        (flag in raw && sanitized[flag] === undefined) ||
        (sanitized[flag] === true && sanitized[value] === undefined),
    );
    if (invalidPair)
      return args.scope === 'model'
        ? normalizeLegacyModelFlags(sanitized)
        : sanitized;
    const flat = normalizeLegacyModelFlags(sanitized);
    // Preserve the boolean itself: a conversation can later switch models.
    if (
      args.scope === 'session' &&
      flat.thinking === false &&
      flat.enableThinking === undefined
    )
      flat.enableThinking = true;
    // The migration record is validated before it is written, and only written when the
    // migration preserved something: an empty record over a non-empty legacy bag would
    // launder garbage into a well-formed empty bag.
    const record = encodeParameterBag(flat);
    const validated = record ? validateStoredParameterBag(record) : null;
    if (!validated || !legacyMigrationIsWritable(raw, validated)) {
      return flat;
    }
    try {
      // Only migrate the record that is still the one that was read: a record cleared,
      // replaced or migrated underneath must not receive this output.
      const current = await args.read();
      if (!sameStoredRecord(current, raw)) {
        return decodeParameterBag(validated, args.scope);
      }
      await args.writeBack(validated);
    } catch (error) {
      console.error('参数迁移写回失败:', error);
    }
    return decodeParameterBag(validated, args.scope);
  });
}

export class ModelParametersService {
  /**
   * 获取指定模型的参数配置
   */
  static async getModelParameters(
    providerName: string,
    modelId: string,
  ): Promise<ModelParameters> {
    return (
      (await ModelParametersService.getModelParametersOrNull(
        providerName,
        modelId,
      )) ?? DEFAULT_MODEL_PARAMETERS
    );
  }

  /**
   * The bag a send would use, or null when the store has nothing for this model.
   *
   * `getModelParameters` answers with a complete bag, which is what a caller that needs one
   * asks for. A screen needs the difference: "nothing stored" and "the user chose the
   * defaults" mean different things to a slider and to a change-detection comparison. Both
   * readers must see the same cleaned, migrated values all the same - the model parameter
   * dialog used to read the stored JSON itself and show a hand-edited `"0.9"` that the wire
   * dropped (#144).
   */
  static async getModelParametersOrNull(
    providerName: string,
    modelId: string,
  ): Promise<ModelParameters | null> {
    const saved = await readStoredParameterBag({
      scope: 'model',
      lockKey: `model:${providerName.toLowerCase()}/${modelId.toLowerCase()}`,
      read: () =>
        specializedStorage.models.getModelParameters(providerName, modelId),
      writeBack: async (record) => {
        assertWriteSucceeded(
          await specializedStorage.models.setModelParameters(
            providerName,
            modelId,
            record,
          ),
          '参数迁移写回',
        );
      },
    });
    if (!saved) return null;
    // #100 retired the boolean's entry point; what is already stored is translated here,
    // on every read, so the wire and every screen read the same meaning. The storage
    // boundary deliberately does not bake this translation into the record: it is
    // provider-dependent, and a record outlives the table that answers for it.
    // `getRawModelParameters` stays available for the one thing that must know a
    // migration happened: the control's explanation. Defaults are not migrated - they are
    // this code's own baseline, not a user's old choice.
    return migrateLegacyThinkingBoolean({
      provider: providerName,
      modelId,
      params: saved,
    }).params;
  }

  /**
   * The stored bag as written, with nothing translated - or null when there is nothing
   * stored. Null matters: `DEFAULT_MODEL_PARAMETERS` carries `enableThinkingLevel: false`,
   * which means "this bag refused a level", and handing that to a model the user never
   * configured would make the control blame the model for an absence.
   *
   * A legacy record is handed back exactly as stored: this reader never migrates and
   * never writes, so an explanation of a migration always describes the bag that is
   * actually in the store. A versioned record is decoded to the flat shape instead - its
   * envelope (`schemaVersion`, `parameters`) is not a bag, and a consumer typed as
   * `ModelParameters` must never receive it as one. A version this code does not know,
   * or a record that is not a bag at all, is null here, exactly as the typed reader
   * says null.
   */
  static async getRawModelParameters(
    providerName: string,
    modelId: string,
  ): Promise<ModelParameters | null> {
    // Deliberately the one reader that skips the migration seam. This reader exists so a
    // control can explain a migration to the user, and that explanation has to be about
    // the bag as it was written: a clamped, trimmed or migrated bag would describe a
    // value the store never held.
    try {
      const saved = await specializedStorage.models.getModelParameters(
        providerName,
        modelId,
      );
      if (saved === null || saved === undefined) return null;
      if (isUnknownVersionParameterBag(saved)) return null;
      if (isVersionedParameterBag(saved)) {
        // An envelope is never handed to a bag consumer as a bag (#173): a version-2
        // record is decoded to the flat shape, any other version is null - the same
        // answer the typed reader gives for it.
        const bag = validateStoredParameterBag(saved);
        return bag ? decodeParameterBag(bag) : null;
      }
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
        return null;
      }
      return saved as ModelParameters;
    } catch (error) {
      console.error('读取原始模型参数失败:', error);
      return null;
    }
  }

  /**
   * The one write path for a stored bag (#173). The bag is cleaned and encoded as the
   * versioned record, validated before it is written, and written under the same per-key
   * lock as a migration write-back and an explicit remove, so a save cannot interleave
   * with either. A record from a version this code does not know - or a versioned record
   * that does not hold the shape it claims - is never overwritten: the save is refused
   * rather than destroying data this code cannot represent. A current record that could
   * not be read is a refusal too: the strict boundary read throws instead of answering
   * "nothing stored".
   */
  private static async writeStoredParameterBag(args: {
    lockKey: string;
    readCurrent: () => Promise<unknown>;
    write: (record: StoredParameterBag) => Promise<void>;
    parameters: ModelParameters;
  }): Promise<void> {
    const flat = sanitizeParameterPatch(args.parameters) as ModelParameters;
    const record = encodeParameterBag(flat);
    const validated = record ? validateStoredParameterBag(record) : null;
    if (!validated) {
      throw new Error('参数包无法写入存储：内容不受支持');
    }
    await withParameterBagLock(args.lockKey, async () => {
      const current = await args.readCurrent();
      if (isUnknownVersionParameterBag(current)) {
        throw new Error('检测到更高版本的参数记录，拒绝覆盖');
      }
      if (isMalformedVersionedParameterBag(current)) {
        throw new Error('检测到损坏的版本化参数记录，拒绝覆盖');
      }
      await args.write(validated);
    });
  }

  /**
   * 保存模型参数配置
   */
  static async setModelParameters(
    providerName: string,
    modelId: string,
    parameters: ModelParameters,
  ): Promise<void> {
    try {
      await ModelParametersService.writeStoredParameterBag({
        lockKey: `model:${providerName.toLowerCase()}/${modelId.toLowerCase()}`,
        readCurrent: () =>
          specializedStorage.models.getModelParameters(providerName, modelId),
        write: async (record) => {
          assertWriteSucceeded(
            await specializedStorage.models.setModelParameters(
              providerName,
              modelId,
              record,
            ),
            '保存模型参数',
          );
        },
        parameters,
      });
    } catch (error) {
      console.error('保存模型参数失败:', error);
      throw error;
    }
  }

  /**
   * 删除模型参数配置
   */
  static async removeModelParameters(
    providerName: string,
    modelId: string,
  ): Promise<void> {
    try {
      // Under the same per-key lock as the migration and the saves (#173): a remove that
      // lands between a migration's read and its write would otherwise be resurrected by
      // that migration's write-back.
      await withParameterBagLock(
        `model:${providerName.toLowerCase()}/${modelId.toLowerCase()}`,
        async () => {
          assertWriteSucceeded(
            await specializedStorage.models.removeModelParameters(
              providerName,
              modelId,
            ),
            '删除模型参数',
          );
        },
      );
    } catch (error) {
      console.error('删除模型参数失败:', error);
      throw error;
    }
  }

  /**
   * Records a context window reported by the provider's model list.
   *
   * It is stored separately from the user's own value so neither side has to win
   * outright: the effective window is the smaller of the two, and a provider that
   * later shrinks its window cannot be masked by a stale larger number.
   */
  static async recordObservedContextWindow(
    providerName: string,
    modelId: string,
    contextWindow: number,
  ): Promise<boolean> {
    const window = Math.floor(Number(contextWindow));
    if (!Number.isFinite(window) || window <= 0) return false;
    try {
      const saved = await ModelParametersService.getModelParameters(
        providerName,
        modelId,
      );
      if (saved.observedContextWindow === window) return false;
      await ModelParametersService.setModelParameters(providerName, modelId, {
        ...saved,
        observedContextWindow: window,
      });
      return true;
    } catch (error) {
      console.warn('[ModelParameters] 记录服务商上报的上下文窗口失败:', error);
      return false;
    }
  }

  /**
   * 实际生效的上下文窗口：用户填写与服务商上报取较小值。
   * 只有两边都没有时才算未知（未知 = 不下发 max_tokens）。
   */
  static effectiveContextWindow(
    params:
      | { contextWindow?: number; observedContextWindow?: number }
      | null
      | undefined,
  ): number | undefined {
    const toPositive = (value: unknown) => {
      const parsed = Math.floor(Number(value));
      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
    };
    const user = toPositive(params?.contextWindow);
    const observed = toPositive(params?.observedContextWindow);
    if (user && observed) return Math.min(user, observed);
    return user ?? observed;
  }

  /**
   * 会话参数只覆盖"要不要下发输出上限"，窗口始终来自模型本身。
   */
  static resolveBudgetParameters(
    model: ModelParameters,
    session?: ModelParameterPatch | null,
  ): ModelParameters {
    if (!session) return model;
    return {
      ...model,
      enableMaxTokens: session.enableMaxTokens ?? model.enableMaxTokens,
      contextWindow: session.contextWindow ?? model.contextWindow,
    };
  }

  /**
   * 获取所有模型参数配置的键
   */
  static async getAllModelParameterKeys(): Promise<string[]> {
    try {
      return await specializedStorage.models.getAllModelParameters();
    } catch (error) {
      console.error('获取所有模型参数键失败:', error);
      return [];
    }
  }

  /**
   * 将模型参数转换为聊天选项格式。
   *
   * `scope` says what the bag is, because the same `undefined` means two different
   * things. A model bag is complete: every value is present, so only an explicit
   * `enableX: true` is a choice - a value alone is the stored default and must not be
   * sent. A session/message bag is a patch: a present value is an override the user
   * wrote, and `enableX: false` is the one thing that removes the inherited value.
   * Either way a default with no explicit switch stays off the wire.
   */
  static convertToChatOptions(
    input: ModelParameterPatch,
    scope: 'model' | 'session' = 'model',
  ): Record<string, any> {
    // A conversation or a message hands this a patch - only what the user touched - so it
    // is cleaned here rather than trusted. Absence is preserved on purpose; a wrong type is
    // dropped as if the value had never been chosen.
    const parameters: ModelParameters = sanitizeParameterPatch(
      input,
    ) as ModelParameters;
    // App-side payloads (advancedOptions) are explicit user input and travel as written;
    // every named parameter below has to earn its way onto the wire.
    const opts: Record<string, any> = { ...(parameters.advancedOptions || {}) };
    // #128: the carrier declaration names the field the model's endpoint reads, and it is
    // a statement about the model made once in its advanced options. A session or message
    // patch chooses levels, never the carrier, so a session-side copy is dropped here
    // instead of winning the merge in mergeSessionParameterOptions.
    if (scope === 'session') delete opts.thinkingCarrier;
    // Only the policy may record the level it actually emitted.
    delete opts.thinkingDeclaredLevel;
    const def = DEFAULT_MODEL_PARAMETERS;

    const shouldSet = (
      enabledFlag: boolean | undefined,
      value: any,
      defValue: any,
    ) => {
      if (value === undefined) return false;
      // An explicit off is an off everywhere: never read it as "inherit" or "default".
      if (enabledFlag === false) return false;
      if (enabledFlag === true) return true;
      // No switch at all. In a complete model bag that is "not chosen" - the value is
      // just the stored default. In a patch, a value that differs from the default is
      // the older way of saying "send this", so keep that meaning for sessions only.
      return scope === 'session' && value !== defValue;
    };

    if (
      shouldSet(
        parameters.enableTemperature,
        parameters.temperature,
        def.temperature,
      )
    ) {
      opts.temperature = parameters.temperature;
    }
    if (
      shouldSet(parameters.enableMaxTokens, parameters.maxTokens, def.maxTokens)
    ) {
      opts.maxTokens = parameters.maxTokens;
    }
    if (shouldSet(parameters.enableTopP, parameters.topP, def.topP)) {
      opts.topP = parameters.topP;
    }
    if (
      shouldSet(
        (parameters as any).enableTopK,
        (parameters as any).topK,
        (def as any).topK,
      )
    ) {
      (opts as any).topK = (parameters as any).topK;
    }
    if (
      shouldSet(
        (parameters as any).enableMinP,
        (parameters as any).minP,
        (def as any).minP,
      )
    ) {
      (opts as any).minP = (parameters as any).minP;
    }
    if (
      shouldSet(
        parameters.enableFrequencyPenalty,
        parameters.frequencyPenalty,
        def.frequencyPenalty,
      )
    ) {
      opts.frequencyPenalty = parameters.frequencyPenalty;
    }
    if (
      shouldSet(
        parameters.enablePresencePenalty,
        parameters.presencePenalty,
        def.presencePenalty,
      )
    ) {
      opts.presencePenalty = parameters.presencePenalty;
    }
    // `stopSequences` lives in the stored bag, not in the type: a session bag written by a
    // partial save simply does not have the key, and this read `.length` off the missing
    // value before the enabled flag was even consulted - so a chat that had never opened the
    // parameters dialog threw on every send once a session bag appeared for it.
    const stopSequences = Array.isArray(parameters.stopSequences)
      ? parameters.stopSequences
      : [];
    if (shouldSet(parameters.enableStopSequences, stopSequences.length, 0)) {
      if (stopSequences.length > 0) {
        opts.stop = stopSequences;
      }
    }

    // 处理思考和流式响应参数
    if (
      shouldSet(parameters.enableThinking, parameters.thinking, def.thinking)
    ) {
      opts.thinking = parameters.thinking;
    }
    // A level is sent only when explicitly enabled and not `auto`, so a model that
    // never touched the control sends exactly what it always sent.
    if (
      parameters.enableThinkingLevel === true &&
      parameters.thinkingLevel &&
      parameters.thinkingLevel !== 'auto'
    ) {
      opts.thinkingLevel = parameters.thinkingLevel;
    }
    if (
      shouldSet(parameters.enableStreaming, parameters.streaming, def.streaming)
    ) {
      opts.streaming = parameters.streaming;
    }
    // Format is a generic app name; each provider that understands it puts it on the
    // wire in its own shape. It used to be previewed but never assembled.
    if (
      shouldSet(parameters.enableFormat, parameters.format, def.format) &&
      parameters.format !== 'none'
    ) {
      opts.format = parameters.format;
    }

    return opts;
  }

  /**
   * 唯一的下发上限判定点。
   *
   * - `enableMaxTokens === false` → 关闭，不下发；
   * - `options.maxTokens` 有值（手动启用或会话覆盖）→ 按有效窗口收敛后下发；
   * - 否则 → 自动：**不下发**，由服务端决定单次能输出多久。
   *
   * 有效窗口同时写进 `contextWindowTokens`，供上下文管理器判断是否需要压缩历史。
   */
  static applyOutputBudget(
    options: Record<string, any>,
    params: {
      contextWindow?: number;
      observedContextWindow?: number;
      enableMaxTokens?: boolean;
    },
  ): Record<string, any> {
    const next = { ...options };
    const window = ModelParametersService.effectiveContextWindow(params);

    // 关闭：不管别处填了什么，都不下发。
    if (params?.enableMaxTokens === false) {
      delete next.maxTokens;
    } else {
      // options 里存在 maxTokens 只可能来自"手动启用"或会话覆盖（convertToChatOptions
      // 在自动模式下不下发），所以这里能区分自动与手动。自动模式交给服务端。
      const budget = resolveOutputBudget({
        contextWindow: window,
        userMaxTokens:
          typeof options.maxTokens === 'number' ? options.maxTokens : undefined,
      });
      if (typeof budget === 'number') next.maxTokens = budget;
      else delete next.maxTokens;
    }

    if (window) next.contextWindowTokens = window;
    else delete next.contextWindowTokens;
    return next;
  }

  /**
   * 反向解析：将通用 ChatOptions 拆解回 ModelParameters 结构（基础参数 + 高级参数）
   * - 会尽量从顶层或 generationConfig 中提取基础参数
   * - 其余参数保留在 advancedOptions 中，且会移除与基础参数重复的字段
   */
  static parseFromChatOptions(
    options: Record<string, any> | null | undefined,
  ): ModelParameters {
    const src: any = options || {};
    const gen: any =
      src.generationConfig && typeof src.generationConfig === 'object'
        ? src.generationConfig
        : {};

    const temperature: number =
      typeof src.temperature === 'number'
        ? src.temperature
        : typeof gen.temperature === 'number'
          ? gen.temperature
          : DEFAULT_MODEL_PARAMETERS.temperature;

    const maxTokens: number =
      typeof src.maxTokens === 'number'
        ? src.maxTokens
        : typeof src.maxOutputTokens === 'number'
          ? src.maxOutputTokens
          : typeof gen.maxOutputTokens === 'number'
            ? gen.maxOutputTokens
            : DEFAULT_MODEL_PARAMETERS.maxTokens;

    // The context window is a capability we track, never a request field.
    const contextWindow: number | undefined =
      typeof src.contextWindow === 'number'
        ? src.contextWindow
        : typeof gen.contextWindow === 'number'
          ? gen.contextWindow
          : undefined;

    const topP: number =
      typeof src.topP === 'number'
        ? src.topP
        : typeof gen.topP === 'number'
          ? gen.topP
          : DEFAULT_MODEL_PARAMETERS.topP;

    const topK: number =
      typeof src.topK === 'number'
        ? src.topK
        : typeof gen.topK === 'number'
          ? gen.topK
          : (DEFAULT_MODEL_PARAMETERS as any).topK || 0;

    const minP: number =
      typeof src.minP === 'number'
        ? src.minP
        : typeof gen.minP === 'number'
          ? gen.minP
          : (DEFAULT_MODEL_PARAMETERS as any).minP || 0;

    const frequencyPenalty: number =
      typeof src.frequencyPenalty === 'number'
        ? src.frequencyPenalty
        : DEFAULT_MODEL_PARAMETERS.frequencyPenalty;

    const presencePenalty: number =
      typeof src.presencePenalty === 'number'
        ? src.presencePenalty
        : DEFAULT_MODEL_PARAMETERS.presencePenalty;

    const stopSeq: string[] = Array.isArray(src.stop)
      ? (src.stop as string[])
      : Array.isArray(gen.stopSequences)
        ? (gen.stopSequences as string[])
        : [];

    // 构造 advancedOptions：从深拷贝的对象中移除基础字段
    const advanced = JSON.parse(JSON.stringify(src || {}));
    // 移除顶层基础字段
    delete advanced.temperature;
    delete advanced.maxTokens;
    delete advanced.maxOutputTokens;
    delete advanced.contextWindow;
    delete advanced.topP;
    delete advanced.topK;
    delete advanced.minP;
    delete advanced.frequencyPenalty;
    delete advanced.presencePenalty;
    delete advanced.stop;
    // 移除 generationConfig 中与基础字段重复的项
    if (
      advanced.generationConfig &&
      typeof advanced.generationConfig === 'object'
    ) {
      if (advanced.generationConfig.temperature !== undefined)
        delete advanced.generationConfig.temperature;
      if (advanced.generationConfig.maxOutputTokens !== undefined)
        delete advanced.generationConfig.maxOutputTokens;
      if (advanced.generationConfig.contextWindow !== undefined)
        delete advanced.generationConfig.contextWindow;
      if (advanced.generationConfig.topP !== undefined)
        delete advanced.generationConfig.topP;
      if (advanced.generationConfig.stopSequences !== undefined)
        delete advanced.generationConfig.stopSequences;
      // 如果 generationConfig 变空对象，保留（兼容后续可能新增字段），不特殊处理
    }

    return {
      temperature,
      maxTokens,
      contextWindow,
      topP,
      topK,
      minP,
      frequencyPenalty,
      presencePenalty,
      stopSequences: stopSeq,
      advancedOptions: advanced,
    } as any;
  }

  // ========== 会话参数相关方法 ==========

  /**
   * 获取指定会话的参数配置
   */
  static async getSessionParameters(
    conversationId: string,
  ): Promise<ModelParameters | null> {
    // Same boundary as a model's bag: a conversation's bag is read by a send *and* by
    // the dialog, and the two must not disagree about what a stored value said. The
    // session scope gets no legacy-flag normalization and no thinking translation here:
    // the send path applies both, with the provider it is actually sending to.
    return readStoredParameterBag({
      scope: 'session',
      lockKey: `session:${conversationId}`,
      read: () =>
        specializedStorage.models.getSessionParameters(conversationId),
      writeBack: async (record) => {
        assertWriteSucceeded(
          await specializedStorage.models.setSessionParameters(
            conversationId,
            record,
          ),
          '会话参数迁移写回',
        );
      },
    });
  }

  /**
   * 保存会话参数配置
   */
  static async setSessionParameters(
    conversationId: string,
    parameters: ModelParameters,
  ): Promise<void> {
    try {
      await ModelParametersService.writeStoredParameterBag({
        lockKey: `session:${conversationId}`,
        readCurrent: () =>
          specializedStorage.models.getSessionParameters(conversationId),
        write: async (record) => {
          assertWriteSucceeded(
            await specializedStorage.models.setSessionParameters(
              conversationId,
              record,
            ),
            '保存会话参数',
          );
        },
        parameters,
      });
    } catch (error) {
      console.error('保存会话参数失败:', error);
      throw error;
    }
  }

  /**
   * 删除会话参数配置
   */
  static async removeSessionParameters(conversationId: string): Promise<void> {
    try {
      // Under the same per-key lock as the migration and the saves (#173), for the same
      // reason as the model record: a remove must not be resurrected by a stale read.
      await withParameterBagLock(`session:${conversationId}`, async () => {
        assertWriteSucceeded(
          await specializedStorage.models.removeSessionParameters(
            conversationId,
          ),
          '删除会话参数',
        );
      });
    } catch (error) {
      console.error('删除会话参数失败:', error);
      throw error;
    }
  }

  /**
   * 获取所有会话参数配置的键
   */
  static async getAllSessionParameterKeys(): Promise<string[]> {
    try {
      return await specializedStorage.models.getAllSessionParameters();
    } catch (error) {
      console.error('获取所有会话参数键失败:', error);
      return [];
    }
  }
}
