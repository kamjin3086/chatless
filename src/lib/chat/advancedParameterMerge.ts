/**
 * The advanced (custom) parameter round-trip both dialogs share.
 *
 * One rule shapes everything here: each saved key has ONE source. A row that was
 * loaded from storage carries the stored value (`raw`) and stores it verbatim until
 * the user edits its text, so an opaque JSON value - a nested object, an array, a
 * `null`, a `'03'` - survives unrelated edits instead of being stringified to
 * `[object Object]` or coerced by `parseFloat`. A row the user did edit stores what
 * its text converts to, and the conversion is JSON parsing only: text that is not
 * valid JSON stays the string that was typed, never a mangled number.
 *
 * The merge is pure and locale-free: `resolveAdvancedOptions` is the one place the
 * raw JSON editor and the rows become a bag, so the preview and the save cannot
 * disagree, and JSON that is not an object is refused instead of being written over
 * what is stored.
 */

/** One row of the custom-parameter editor.
 *
 * `raw` is the value as it was loaded from storage. It is stored verbatim while it
 * is present; editing the row's text or its string checkbox clears it, and the row
 * then stores what its text converts to. `undefined` means the row was never
 * derived from a stored value (a freshly added row). */
export interface CustomParameterRow {
  key: string;
  /** The text shown in the value input. */
  value: string;
  /** Keep the value a string even when the text looks like JSON. */
  asString: boolean;
  /** The stored value this row was derived from, until its text is edited. */
  raw?: unknown;
}

/** Why the raw JSON text could not be used as advanced options. */
export type AdvancedOptionsErrorKind = 'invalidJson' | 'notAnObject';

export interface AdvancedOptionsResolution {
  /** True when the JSON text was empty or a plain object. False when it was
   * refused: the caller shows `error` and must not save over what is stored. */
  ok: boolean;
  /** Why the JSON text was refused, for the caller to localize. */
  error?: AdvancedOptionsErrorKind;
  /** The JSON parser's own message, when `error` is `invalidJson`. */
  detail?: string;
  /** Best-effort bag: a refused JSON contributes nothing, the rows always do, so
   * the preview and the thinking advisory keep working while the error shows. */
  advanced: Record<string, any>;
}

/** The text a stored value is shown as: strings verbatim, everything else as JSON,
 * so a nested value reads as `{"a":1}` and never as `[object Object]`. */
export function displayTextForStoredValue(value: unknown): string {
  if (typeof value === 'string') return value;
  const text = JSON.stringify(value);
  return typeof text === 'string' ? text : String(value);
}

/** The rows a stored advancedOptions bag becomes: one per key, each carrying the
 * stored value so an unedited row round-trips it exactly. */
export function rowsFromAdvancedOptions(
  advancedOptions: Record<string, any> | undefined | null,
): CustomParameterRow[] {
  const rows: CustomParameterRow[] = [];
  if (
    !advancedOptions ||
    typeof advancedOptions !== 'object' ||
    Array.isArray(advancedOptions)
  ) {
    return rows;
  }
  for (const [key, value] of Object.entries(advancedOptions)) {
    rows.push({
      key,
      value: displayTextForStoredValue(value),
      asString: typeof value === 'string',
      raw: value,
    });
  }
  return rows;
}

/** The value a row's text converts to. JSON parsing only: `'03'` and `'123abc'`
 * stay the strings they are, `'123'` and `'false'` become their JSON values, and
 * `asString` stores the text exactly as typed. The old parseFloat coercion turned
 * `'03'` into `3` and `'123abc'` into `123`; this never does. */
export function parseRowText(text: string, asString: boolean): unknown {
  if (asString) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The value a row stores: its untouched stored value, or its converted text. */
export function rowToStoredValue(row: CustomParameterRow): unknown {
  if (row.raw !== undefined) return row.raw;
  return parseRowText(row.value, row.asString);
}

/** Assign a key that may be `__proto__` without touching the object's prototype:
 * a plain assignment would hit the `Object.prototype` setter and pollute instead
 * of storing the key. */
function setAdvancedKey(
  target: Record<string, any>,
  key: string,
  value: unknown,
): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return;
  }
  target[key] = value;
}

/** Apply rows onto a bag: unnamed rows and rows with no value yet contribute
 * nothing; a row whose text was never edited contributes its stored value, so a
 * stored empty string survives while a freshly added empty row does not. */
function applyRows(
  target: Record<string, any>,
  rows: CustomParameterRow[],
): void {
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    if (row.raw === undefined && row.value === '') continue;
    setAdvancedKey(target, key, rowToStoredValue(row));
  }
}

/** The stored shape of the custom rows: named entries, blanks dropped. */
export function rowsToAdvancedOptions(
  rows: CustomParameterRow[],
): Record<string, any> {
  const custom: Record<string, any> = {};
  applyRows(custom, rows);
  return custom;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The one merge both the preview and the save use: the raw JSON under the custom
 * rows, a row winning a key both speak about. JSON that does not parse, or that is
 * not a plain object, is refused (`ok: false`) and contributes nothing - the bag
 * that comes back holds only the rows, so a refused edit can never overwrite the
 * stored advanced options. */
export function resolveAdvancedOptions(
  jsonText: string,
  rows: CustomParameterRow[],
): AdvancedOptionsResolution {
  const trimmed = (jsonText ?? '').trim();
  const advanced: Record<string, any> = {};
  if (trimmed !== '') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (e) {
      return {
        ok: false,
        error: 'invalidJson',
        detail: e instanceof Error ? e.message : undefined,
        advanced: rowsToAdvancedOptions(rows),
      };
    }
    if (!isPlainObject(parsed)) {
      return {
        ok: false,
        error: 'notAnObject',
        advanced: rowsToAdvancedOptions(rows),
      };
    }
    for (const [key, value] of Object.entries(parsed)) {
      setAdvancedKey(advanced, key, value);
    }
  }
  applyRows(advanced, rows);
  return { ok: true, advanced };
}
