import { expect, it } from 'vitest';
import { builtinGuidance, failureGuide } from '../builtin/guidance';
import { builtinSkillsForPlatform } from '../builtin';
import { buildSkillIndex } from '../skillIndex';
import type { RuntimePlatform } from '@/lib/utils/runtimePlatform';

const catalog = [
  'script__run',
  'shell__run',
  'android_directory__inventory',
  'android_photos__group',
].map((name) => ({ name }));
function fixture(
  platform: RuntimePlatform,
  text: string,
  explicitIds: string[] = [],
) {
  const entries = builtinSkillsForPlatform(platform).map((s) => ({
    ...s,
    builtin: true,
  }));
  const index = buildSkillIndex(entries, { explicitIds });
  const { blocks, guides } = builtinGuidance(platform, index, catalog, text);
  const indexOnly = index.indexText || '';
  const contextual = [indexOnly, ...blocks.map((b) => b.content)].join('\n');
  const all = [
    indexOnly,
    ...Array.from(guides.values(), (b) => b.content),
  ].join('\n');
  return {
    indexOnly,
    contextual,
    all,
    full: blocks.filter((b) => b.layer === 'turn').map((b) => b.id),
  };
}

it.each<[RuntimePlatform, string, string[]]>([
  ['android', '用 JavaScript 计算一下这个表格。', ['android-scripting']],
  ['android', '整理一下下载里的文件。', ['android-organizing']],
  [
    'android',
    'Read the attached file and summarize it.',
    ['android-file-work'],
  ],
  ['windows', 'Run this shell command for me.', ['chatless-desktop-shell']],
  ['linux', '查看一下这个仓库的状态。', ['chatless-desktop-git']],
  ['macos', 'Check git status', ['chatless-desktop-git']],
  ['android', 'Check git status', []],
  ['linux', '用脚本算一下这批数据的总和。', []],
  ['android', '你好', []],
  ['windows', 'write a poem', []],
  ['linux', '查看订单状态', []],
  ['android', 'Explain how to run JavaScript', []],
  ['android', 'Do not run JavaScript', []],
  ['linux', 'Show me the different options.', []],
  ['android', 'I lost the attached file', []],
  ['android', 'Run a shell script', []],
  ['android', 'Convert this description to English.', []],
  ['android', '计算 JSON 中的数字', []],
  ['android', 'Run TypeScript in the browser', []],
  ['android', "He said: 'run a script'", []],
  ['android', '用 JS 计算质数', ['android-scripting']],
  ['android', '执行JavaScript计算总和', ['android-scripting']],
  ['android', '执行一段 Python 脚本', []],
  ['android', '请写一个 JavaScript 脚本并执行', ['android-scripting']],
  ['android', 'Write and run a JS script', ['android-scripting']],
  ['linux', 'Compare the price of this product on GitHub', []],
])(
  'compares index, contextual and all eligible on %s: %s',
  (platform, text, ids) => {
    const r = fixture(platform, text);
    expect(r.full).toEqual(ids.map((id) => 'builtin:' + id));
    expect(r.indexOnly).not.toContain('[Already read:');
    expect(r.all).toContain('[Already read:');
    if (!ids.length) expect(r.contextual).not.toContain('[Already read:');
    for (const id of ids)
      expect(r.contextual.split(`[Already read: ${id}]`)).toHaveLength(2);
  },
);

it('includes QuickJS limits in essentials and a runnable asynchronous example in the guide', () => {
  const { contextual, all } = fixture('android', 'hello');
  expect(contextual).toContain('not Node.js');
  expect(contextual).toContain('top-level return');
  expect(all).toContain('(async () => {');
  expect(all).not.toContain('\nconst response = await fetch(');
});

it('respects explicit selection, package ownership, tool availability and platform even with stale ids', () => {
  const id = 'android-scripting';
  expect(fixture('android', '整理下载文件', [id]).full).toEqual([
    'builtin:android-organizing',
    'builtin:' + id,
  ]);
  expect(fixture('android', '使用脚本计算总和', [id]).full).toEqual([
    'builtin:' + id,
  ]);
  expect(
    fixture('android', '用 JS 计算质数', ['android-file-work']).full,
  ).toEqual(['builtin:android-file-work', 'builtin:' + id]);
  for (const builtin of [true, false]) {
    const index = buildSkillIndex(
      [{ builtin, id, name: 'PRIVATE', description: 'PRIVATE' }],
      { explicitIds: [id] },
    );
    expect(builtinGuidance('linux', index, catalog, '').guides.size).toBe(0);
    expect(builtinGuidance('android', index, [], '').guides.size).toBe(0);
    const g = builtinGuidance('android', index, catalog, '');
    expect(g.guides.size).toBe(Number(builtin));
    expect(JSON.stringify(g.blocks)).not.toContain('PRIVATE');
  }
});

it('never takes routing from prose, unknown outcomes or third-party errors', () => {
  const error = { code: 'SYNTAX' };
  expect(
    failureGuide('android_directory', 'read_file', {
      error: { code: 'NO_SUCH_PATH' },
    }),
  ).toBe('android-file-work');
  expect(failureGuide('other', 'run', { error })).toBeUndefined();
  expect(
    failureGuide('script', 'run', { error, resultStatus: 'unknown' }),
  ).toBeUndefined();
  expect(failureGuide('script', 'run', { error: 'SYNTAX' })).toBeUndefined();
  expect(
    failureGuide('shell', 'run', { errorDetails: { code: 'TOOL_FAILED' } }),
  ).toBe('chatless-desktop-shell');
  expect(
    failureGuide('android_directory', 'read_file', {
      error: { code: 'NO_SUCH_FILE' },
    }),
  ).toBe('android-file-work');
});
