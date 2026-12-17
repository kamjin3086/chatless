/**
 * The advanced (custom) parameter round-trip: the rows a stored `advancedOptions` bag
 * becomes and the bag they become must be the same bag - nested objects, arrays, null
 * and look-alike strings included - and the one merge the preview and the save share
 * must refuse JSON that is not an object instead of writing it over what is stored.
 *
 * These drive the real helpers both dialogs import, because the acceptance boundary is
 * load -> editor -> save/preview: a value the dialog loaded must come back out the same,
 * and a hand-edited bag must never be silently replaced by a coerced copy of itself.
 */
import { describe, expect, it } from 'vitest';
import {
  displayTextForStoredValue,
  parseRowText,
  resolveAdvancedOptions,
  rowToStoredValue,
  rowsFromAdvancedOptions,
  rowsToAdvancedOptions,
  type CustomParameterRow,
} from '../advancedParameterMerge';

describe('stored values survive the editor untouched', () => {
  const bag: Record<string, any> = {
    nested: { a: 1, b: [1, 2] },
    list: [1, 'two', null],
    nothing: null,
    empty: '',
    zeroString: '03',
    falseString: 'false',
    mixed: '123abc',
    zero: 0,
    off: false,
    on: true,
    numeric: 123,
    text: 'hello',
  };

  it('round-trips a stored bag through rows and back without coercion', () => {
    const rows = rowsFromAdvancedOptions(bag);
    expect(rowsToAdvancedOptions(rows)).toEqual(bag);
  });

  it('never shows a nested value as [object Object]', () => {
    const rows = rowsFromAdvancedOptions(bag);
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
    expect(byKey.nested?.value).toBe('{"a":1,"b":[1,2]}');
    expect(byKey.nested?.value).not.toBe('[object Object]');
    expect(byKey.list?.value).toBe('[1,"two",null]');
    expect(byKey.nothing?.value).toBe('null');
    expect(byKey.zeroString?.value).toBe('03');
    expect(byKey.zero?.value).toBe('0');
  });

  it('displays a stored value as JSON, strings verbatim', () => {
    expect(displayTextForStoredValue({ a: 1 })).toBe('{"a":1}');
    expect(displayTextForStoredValue([1, 2])).toBe('[1,2]');
    expect(displayTextForStoredValue(null)).toBe('null');
    expect(displayTextForStoredValue(0)).toBe('0');
    expect(displayTextForStoredValue(false)).toBe('false');
    expect(displayTextForStoredValue('03')).toBe('03');
  });

  it('keeps look-alike strings as strings when the row text is parsed', () => {
    // The old parseFloat coercion turned '03' into 3 and '123abc' into 123.
    expect(parseRowText('03', false)).toBe('03');
    expect(parseRowText('123abc', false)).toBe('123abc');
    expect(parseRowText('', false)).toBe('');
    // Unambiguous JSON still converts, so zero/false stay opinions, not strings.
    expect(parseRowText('123', false)).toBe(123);
    expect(parseRowText('0', false)).toBe(0);
    expect(parseRowText('false', false)).toBe(false);
    expect(parseRowText('true', false)).toBe(true);
    expect(parseRowText('null', false)).toBe(null);
    expect(parseRowText('{"a":1}', false)).toEqual({ a: 1 });
    expect(parseRowText('[1,2]', false)).toEqual([1, 2]);
    // asString is the escape hatch: the text is stored exactly as typed.
    expect(parseRowText('03', true)).toBe('03');
    expect(parseRowText('false', true)).toBe('false');
    expect(parseRowText('123', true)).toBe('123');
  });

  it('stores an untouched row as its stored value, an edited row as its text', () => {
    const untouched: CustomParameterRow = {
      key: 'k',
      value: '03',
      asString: false,
      raw: '03',
    };
    expect(rowToStoredValue(untouched)).toBe('03');
    const editedString: CustomParameterRow = {
      key: 'k',
      value: '03',
      asString: false,
    };
    expect(rowToStoredValue(editedString)).toBe('03');
    const editedNumber: CustomParameterRow = {
      key: 'k',
      value: '123',
      asString: false,
    };
    expect(rowToStoredValue(editedNumber)).toBe(123);
    const editedObject: CustomParameterRow = {
      key: 'k',
      value: '{"a":1}',
      asString: false,
    };
    expect(rowToStoredValue(editedObject)).toEqual({ a: 1 });
  });

  it('drops unnamed and untouched-empty rows, keeps a stored empty string', () => {
    const rows = rowsFromAdvancedOptions({ kept: '', dropped: '' });
    // A stored empty string is a value; simulate the editor's two empty shapes.
    const resolved = rowsToAdvancedOptions([
      { key: '', value: 'x', asString: false },
      { key: '  ', value: 'x', asString: false },
      { key: 'k', value: '', asString: false },
      { key: 'kept', value: '', asString: false, raw: '' },
    ]);
    expect(resolved).toEqual({ kept: '' });
    expect(rows.map((row) => row.key)).toEqual(['kept', 'dropped']);
  });
});

describe('the one merge the preview and the save share', () => {
  it('merges the JSON object under the rows, a row winning a shared key', () => {
    const rows: CustomParameterRow[] = [
      { key: 'knob', value: 'row', asString: true, raw: 'row' },
    ];
    const resolved = resolveAdvancedOptions('{"a":1,"knob":"json"}', rows);
    expect(resolved.ok).toBe(true);
    expect(resolved.advanced).toEqual({ a: 1, knob: 'row' });
  });

  it('treats empty JSON as no JSON part', () => {
    const empty = resolveAdvancedOptions('', [
      { key: 'k', value: '1', asString: false },
    ]);
    expect(empty.ok).toBe(true);
    expect(empty.advanced).toEqual({ k: 1 });
    const braces = resolveAdvancedOptions('{}', []);
    expect(braces.ok).toBe(true);
    expect(braces.advanced).toEqual({});
  });

  it('refuses malformed JSON and keeps the rows, overwriting nothing', () => {
    const rows: CustomParameterRow[] = [
      { key: 'k', value: 'v', asString: true, raw: 'v' },
    ];
    const resolved = resolveAdvancedOptions('{oops', rows);
    expect(resolved.ok).toBe(false);
    expect(resolved.error).toBe('invalidJson');
    expect(resolved.advanced).toEqual({ k: 'v' });
  });

  it.each([
    ['null', 'null'],
    ['array', '[1,2]'],
    ['number', '5'],
    ['string', '"text"'],
    ['boolean', 'true'],
  ])(
    'refuses non-object JSON (%s) without overwriting the stored bag',
    (_label, text) => {
      const resolved = resolveAdvancedOptions(text, []);
      expect(resolved.ok).toBe(false);
      expect(resolved.error).toBe('notAnObject');
      expect(resolved.advanced).toEqual({});
    },
  );

  it('treats a __proto__ key as a normal key, never a prototype', () => {
    const fromJson = resolveAdvancedOptions(
      '{"__proto__":{"polluted":1},"a":2}',
      [],
    );
    expect(fromJson.ok).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(fromJson.advanced, '__proto__'),
    ).toBe(true);
    expect(({} as any).polluted).toBeUndefined();
    expect(
      (JSON.parse(JSON.stringify(fromJson.advanced)) as any).__proto__,
    ).toEqual({ polluted: 1 });

    const fromRow = resolveAdvancedOptions('{}', [
      { key: '__proto__', value: '', asString: false, raw: { polluted: 2 } },
    ]);
    expect(
      Object.prototype.hasOwnProperty.call(fromRow.advanced, '__proto__'),
    ).toBe(true);
    expect(({} as any).polluted).toBeUndefined();
  });
});
