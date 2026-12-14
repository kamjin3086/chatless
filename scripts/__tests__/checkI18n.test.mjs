import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  countUiText,
  diffCounts,
  isExcludedPath,
  main,
} from '../check-i18n.mjs';

/**
 * #179: the ratchet that stops new hardcoded UI text. Two halves are tested here.
 *
 * The metric half: which strings count as user-facing. The exclusions are a tested list,
 * not a glob someone can widen in the same PR - a neighbour of an excluded directory must
 * still be scanned, and a file the check cannot parse must be reported, not counted as 0.
 *
 * The ratchet half: a file's recorded count may fall, never rise, and a file with no
 * baseline entry starts at zero. Staged mode judges the git index - the worktree is not
 * what gets committed - including the baseline itself, so a raised count only passes when
 * the raised baseline is what is staged.
 */

describe('the exclusion list is explicit and does not widen', () => {
  it('excludes dictionaries, dev-tools surfaces, sample data and tests by exact prefix', () => {
    for (const p of [
      'src/i18n/locales/zh-CN.ts',
      'src/i18n/types.ts',
      'src/app/dev-tools/page.tsx',
      'src/components/dev/SampleDataManager.tsx',
      'src/components/devtools/HttpRequestDebugger.tsx',
      'src/lib/dev/reportClientFailure.ts',
      'src/lib/__admin__/devTools.ts',
      'src/lib/sampleDataInitializer.ts',
      'src/components/chat/__tests__/ChatInput.test.tsx',
      'src/lib/foo.spec.ts',
      'src/lib/foo.test.tsx',
    ]) {
      expect(isExcludedPath(p), p).toBe(true);
    }
  });

  it('still scans a neighbour of an excluded directory, and the shipped error views', () => {
    for (const p of [
      'src/components/developer/Tools.tsx', // neighbour of src/components/dev/
      'src/components/settings/WorkspaceSettings.tsx',
      'src/app/settings/page.tsx',
      'src/components/errors/AppRecoveryView.tsx',
      'src/lib/sync/core/types.ts',
      'src/store/webDavSyncStore.ts',
    ]) {
      expect(isExcludedPath(p), p).toBe(false);
    }
  });

  it('excludes the two dev-gated settings panels by exact file, and still scans their neighbours', () => {
    // Both are dev-only: ProviderSettings and ProviderTableRow open the debugger only under
    // isDevelopmentEnvironment(), and SchemaModelQuickPicker is imported by the debugger alone.
    expect(
      isExcludedPath('src/components/settings/ModelFetchDebugger.tsx'),
    ).toBe(true);
    expect(
      isExcludedPath('src/components/settings/SchemaModelQuickPicker.tsx'),
    ).toBe(true);
    for (const p of [
      'src/components/settings/ProviderSettings.tsx',
      'src/components/settings/AiModelSettings.tsx',
      'src/components/settings/PersonalizationSettings.tsx',
      // an exact file exclusion must not become a name prefix
      'src/components/settings/ModelFetchDebuggerPanel.tsx',
      'src/components/settings/ModelFetchDebugger.tsx.mobile.tsx',
      'src/lib/sampleDataInitializer.tsx',
      'src/components/settings/SchemaModelQuickPickerCard.tsx',
    ]) {
      expect(isExcludedPath(p), p).toBe(false);
    }
  });
});

describe('what counts as user-facing text', () => {
  const count = (rel, src) => countUiText(rel, src).count;

  it('counts JSX text, and counts split text once per node', () => {
    expect(
      count(
        'src/a.tsx',
        'export default function A() { return <div>设置</div>; }',
      ),
    ).toBe(1);
    expect(
      count(
        'src/a.tsx',
        'export default function A() { return <div>已选择{name}项</div>; }',
      ),
    ).toBe(2);
  });

  it('does not count English JSX text - the metric is CJK-bearing, a documented limit', () => {
    expect(
      count(
        'src/a.tsx',
        'export default function A() { return <div>Settings</div>; }',
      ),
    ).toBe(0);
  });

  it('counts display attributes in both aria spellings, and not their t() keys', () => {
    expect(count('src/a.tsx', 'const a = <Button title="设置" />;')).toBe(1);
    expect(
      count('src/a.tsx', 'const a = <input placeholder="搜索提示词" />;'),
    ).toBe(1);
    expect(count('src/a.tsx', 'const a = <img alt="图标" />;')).toBe(1);
    expect(count('src/a.tsx', 'const a = <div aria-label="关闭" />;')).toBe(1);
    expect(count('src/a.tsx', 'const a = <div ariaLabel="关闭" />;')).toBe(1);
    expect(
      count('src/a.tsx', "const a = <Button title={t('nav.settings')} />;"),
    ).toBe(0);
  });

  it('does not count non-display attributes', () => {
    expect(
      count(
        'src/a.tsx',
        'const a = <Button className="btn" value="zh" data-id="x" onClick={run} />;',
      ),
    ).toBe(0);
  });

  it('counts both branches of a conditional display attribute', () => {
    expect(
      count(
        'src/a.tsx',
        'const a = <Button title={open ? "展开" : "收起"} />;',
      ),
    ).toBe(2);
  });

  it('counts conditional and template children, and not comparison operands', () => {
    expect(
      count('src/a.tsx', 'const a = <div>{count > 0 ? "有消息" : ""}</div>;'),
    ).toBe(1);
    expect(
      count(
        'src/a.tsx',
        'const a = <div>{status === "已完成" && <b>好了</b>}</div>;',
      ),
    ).toBe(1);
    expect(count('src/a.tsx', 'const a = <div>{`已选择 ${n} 项`}</div>;')).toBe(
      1,
    );
  });

  it('counts a template once even when its holes carry text, and not outside a render position', () => {
    expect(
      count('src/a.tsx', 'const a = <div>{`x${cond ? "中" : ""}`}</div>;'),
    ).toBe(1);
    expect(
      count('src/a.tsx', 'const a = <div>{`已${`选${n}`}择`}</div>;'),
    ).toBe(1);
    expect(count('src/a.tsx', 'const s = `中文${x}`;')).toBe(0);
    expect(count('src/a.tsx', 'const cmd = `git ${x}`;')).toBe(0);
  });

  it('counts toast, alert and confirm text, including options descriptions', () => {
    expect(count('src/a.tsx', "toast.success('已复制');")).toBe(1);
    expect(count('src/a.tsx', 'toast.error(`保存失败：${e}`);')).toBe(1);
    expect(count('src/a.tsx', "alert('确定删除？');")).toBe(1);
    expect(count('src/a.tsx', "confirm('删除该会话？');")).toBe(1);
    expect(
      count('src/a.tsx', "toast.error('失败', { description: '详情' });"),
    ).toBe(2);
    expect(count('src/a.tsx', "toast.error(t('chat.exportFailed'));")).toBe(0);
  });

  it('counts visible labels and titles in object literals, in .ts files too', () => {
    expect(count('src/a.ts', "export const INFO = { label: '提示词' };")).toBe(
      1,
    );
    expect(
      count('src/a.tsx', 'const opts = [{ value: "off", label: "关闭" }];'),
    ).toBe(1);
    expect(count('src/a.tsx', 'const c = { title: `选择：${name}` };')).toBe(1);
    expect(count('src/a.tsx', "const a = { 'aria-label': '关闭' };")).toBe(1);
    expect(count('src/a.tsx', 'const o = { label: ok ? "开" : "关" };')).toBe(
      2,
    );
  });

  it('does not let a display property leak into a nested object value', () => {
    // A JSON schema for a model tool puts its prose under a `title` property; that is not
    // render text. A display-named property nested deeper is caught by its own rule.
    expect(
      count(
        'src/a.ts',
        "const s = { title: { type: 'string', description: '文件清单' } };",
      ),
    ).toBe(0);
    expect(count('src/a.ts', "const s = { meta: { label: '中文' } };")).toBe(1);
  });

  it('does not count styled-jsx CSS blocks', () => {
    expect(
      count(
        'src/a.tsx',
        'const a = <style jsx global>{`/* 中文 */ .a { color: red; }`}</style>;',
      ),
    ).toBe(0);
  });

  it('reports the toast kind, not the prop kind', () => {
    const res = countUiText('src/a.tsx', "toast.error('已复制');");
    expect(res.findings[0].kind).toBe('toast');
  });

  it('does not count standalone descriptions - model-facing format text lives there', () => {
    expect(
      count(
        'src/a.ts',
        "const fmt = { description: 'OpenAI 标准函数调用格式' };",
      ),
    ).toBe(0);
  });

  it('does not count console text, comments, error messages or type strings', () => {
    expect(
      count(
        'src/a.ts',
        "console.log('中文日志'); console.error({ title: '中文' });",
      ),
    ).toBe(0);
    expect(
      count(
        'src/a.tsx',
        '// 设置\n/* 中文 */\nconst a = <div>{/* 注释 */}好</div>;',
      ),
    ).toBe(1);
    expect(count('src/a.ts', "throw new Error('删除文档失败');")).toBe(0);
    expect(count('src/a.ts', "type S = '已完成' | '进行中';")).toBe(0);
  });

  it('reports the line and kind of every counted string', () => {
    const res = countUiText(
      'src/a.tsx',
      'const a = 1;\nconst b = <div title="设置" />;\n',
    );
    expect(res.findings).toEqual([{ line: 2, kind: 'prop', text: '设置' }]);
  });

  it('surfaces parse errors instead of counting a file it cannot read', () => {
    const res = countUiText(
      'src/a.tsx',
      'const a = ;;;\nconst b = <div>设置</div>;',
    );
    expect(res.parseErrors.length).toBeGreaterThan(0);
  });
});

describe('the ratchet itself', () => {
  const entry = (count, findings = []) => ({
    count,
    findings,
    parseErrors: [],
  });

  it('passes equal and lower counts, fails higher ones with file:line', () => {
    const baseline = { 'src/a.tsx': 3, 'src/b.tsx': 1 };
    const current = {
      'src/a.tsx': entry(3),
      'src/b.tsx': entry(2, [{ line: 9, kind: 'jsx-text', text: '新' }]),
    };
    const { violations, stale } = diffCounts(current, baseline);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      path: 'src/b.tsx',
      before: 1,
      after: 2,
    });
    expect(violations[0].findings[0].line).toBe(9);
    expect(stale).toEqual([]);
  });

  it('defaults a file with no baseline entry to zero', () => {
    const current = {
      'src/new.tsx': entry(2, [{ line: 1, kind: 'jsx-text', text: '新标签' }]),
    };
    const { violations } = diffCounts(current, {});
    expect(violations[0]).toMatchObject({
      path: 'src/new.tsx',
      before: 0,
      after: 2,
    });
  });

  it('names baseline entries whose file is gone or now excluded', () => {
    const { stale } = diffCounts(
      { 'src/a.tsx': entry(0) },
      { 'src/a.tsx': 2, 'src/gone.ts': 5 },
    );
    expect(stale).toEqual(['src/gone.ts']);
  });
});

describe('staged mode judges the index, not the worktree', () => {
  const tempRoots = [];
  function makeRepo() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-i18n-'));
    tempRoots.push(root);
    const git = (...args) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    const write = (file, text) => {
      const abs = path.join(root, file);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
    };
    return { root, git, write };
  }

  // vitest exits before these would otherwise leak under /tmp.
  process.on('exit', () => {
    for (const root of tempRoots)
      fs.rmSync(root, { recursive: true, force: true });
  });

  function committedRepo() {
    const repo = makeRepo();
    repo.write(
      'src/panel.tsx',
      'export default function P() { return <div>设置</div>; }',
    );
    repo.write(
      'scripts/i18n-ui-baseline.json',
      JSON.stringify({
        generatedAt: '2026-01-01T00:00:00.000Z',
        counts: { 'src/panel.tsx': 1 },
      }),
    );
    repo.git('add', '-A');
    repo.git('commit', '-qm', 'base');
    return repo;
  }

  it('fails when a staged file gains text the baseline does not record, and points at the line', () => {
    const { root, git, write } = committedRepo();
    write(
      'src/panel.tsx',
      'export default function P() { return <div>设置<span>确定</span></div>; }',
    );
    git('add', 'src/panel.tsx');
    const lines = [];
    const code = main(['--staged'], { root, write: (l) => lines.push(l) });
    expect(code).toBe(1);
    const out = lines.join('\n');
    expect(out).toContain('src/panel.tsx: 1 → 2');
    expect(out).toMatch(/src\/panel\.tsx:1 \[jsx-text\]/);
  });

  it('ignores worktree changes that are not staged', () => {
    const { root, write } = committedRepo();
    write(
      'src/panel.tsx',
      'export default function P() { return <div>设置<span>确定</span></div>; }',
    );
    expect(main(['--staged'], { root, write: () => {} })).toBe(0);
  });

  it('judges the baseline that is staged, not the worktree copy', () => {
    const { root, git, write } = committedRepo();
    write(
      'src/panel.tsx',
      'export default function P() { return <div>设置<span>确定</span></div>; }',
    );
    write(
      'scripts/i18n-ui-baseline.json',
      JSON.stringify({
        generatedAt: '2026-01-01T00:00:00.000Z',
        counts: { 'src/panel.tsx': 2 },
      }),
    );
    git('add', 'src/panel.tsx', 'scripts/i18n-ui-baseline.json');
    expect(main(['--staged'], { root, write: () => {} })).toBe(0);
    // unstage the raised baseline: the index still records 1, so the increase must fail
    git('restore', '--staged', 'scripts/i18n-ui-baseline.json');
    expect(main(['--staged'], { root, write: () => {} })).toBe(1);
  });

  it('flags a baseline entry whose staged change deletes the file', () => {
    const { root, git } = committedRepo();
    git('rm', '-q', 'src/panel.tsx');
    const lines = [];
    const code = main(['--staged'], { root, write: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('src/panel.tsx');
  });

  it('handles a staged path containing a space', () => {
    const { root, git, write } = makeRepo();
    write(
      'src/my panel.tsx',
      'export default function P() { return <div>ok</div>; }',
    );
    git('add', '-A');
    git('commit', '-qm', 'base');
    write(
      'scripts/i18n-ui-baseline.json',
      JSON.stringify({ generatedAt: '2026-01-01T00:00:00.000Z', counts: {} }),
    );
    write(
      'src/my panel.tsx',
      'export default function P() { return <div>设置</div>; }',
    );
    git('add', 'src/my panel.tsx', 'scripts/i18n-ui-baseline.json');
    const lines = [];
    const code = main(['--staged'], { root, write: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('src/my panel.tsx');
  });

  it('fails a staged file that cannot be parsed', () => {
    const { root, git, write } = makeRepo();
    write(
      'scripts/i18n-ui-baseline.json',
      JSON.stringify({ generatedAt: '2026-01-01T00:00:00.000Z', counts: {} }),
    );
    write('src/bad.tsx', 'const a = ;;;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    write('src/bad.tsx', 'const a = ;;;\nconst b = <div>设置</div>;\n');
    git('add', 'src/bad.tsx');
    const lines = [];
    const code = main(['--staged'], { root, write: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/parse/i);
  });

  it('judges a renamed file at its new path, which starts at zero', () => {
    const { root, git } = committedRepo();
    git('mv', 'src/panel.tsx', 'src/moved.tsx');
    const lines = [];
    const code = main(['--staged'], { root, write: (l) => lines.push(l) });
    expect(code).toBe(1);
    const out = lines.join('\n');
    expect(out).toContain('src/moved.tsx'); // the new path is judged, and starts at zero
    expect(out).toContain('src/panel.tsx'); // the old path is now a stale baseline entry
  });

  it('fails closed when the staged baseline is unreadable, without borrowing the worktree copy', () => {
    const { root, git, write } = committedRepo();
    // A good baseline is committed; stage a broken one, then restore the worktree copy.
    // The index holds the broken file, so the judgment must fail, not consult the worktree.
    write('scripts/i18n-ui-baseline.json', '{ broken json');
    git('add', 'scripts/i18n-ui-baseline.json');
    write(
      'scripts/i18n-ui-baseline.json',
      JSON.stringify({
        generatedAt: '2026-01-01T00:00:00.000Z',
        counts: { 'src/panel.tsx': 1 },
      }),
    );
    const lines = [];
    const code = main(['--staged'], { root, write: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/baseline/i);
  });

  it('fails closed when no baseline is in the index, even if one sits in the worktree', () => {
    const { root, git, write } = makeRepo();
    write(
      'src/panel.tsx',
      'export default function P() { return <div>设置</div>; }',
    );
    git('add', 'src/panel.tsx');
    git('commit', '-qm', 'base');
    write(
      'scripts/i18n-ui-baseline.json',
      JSON.stringify({
        generatedAt: '2026-01-01T00:00:00.000Z',
        counts: { 'src/panel.tsx': 1 },
      }),
    );
    // The baseline exists in the worktree but was never staged; the index is what commits.
    const lines = [];
    const code = main(['--staged'], { root, write: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/baseline/i);
  });

  it('writes a baseline with only positive counts and a generated-at header', () => {
    const { root, git, write } = makeRepo();
    write(
      'src/panel.tsx',
      'export default function P() { return <div>设置</div>; }',
    );
    write(
      'src/clean.tsx',
      'export default function C() { return <div>ok</div>; }',
    );
    git('add', '-A');
    git('commit', '-qm', 'base');
    expect(main(['--update-baseline'], { root, write: () => {} })).toBe(0);
    const doc = JSON.parse(
      fs.readFileSync(path.join(root, 'scripts/i18n-ui-baseline.json'), 'utf8'),
    );
    expect(doc.counts).toEqual({ 'src/panel.tsx': 1 });
    expect(typeof doc.generatedAt).toBe('string');
    expect(main([], { root, write: () => {} })).toBe(0);
  });

  it('emits machine-readable violations with --json', () => {
    const { root, git, write } = committedRepo();
    write(
      'src/panel.tsx',
      'export default function P() { return <div>设置<span>确定</span></div>; }',
    );
    git('add', 'src/panel.tsx');
    const lines = [];
    const code = main(['--staged', '--json'], {
      root,
      write: (l) => lines.push(l),
    });
    expect(code).toBe(1);
    const doc = JSON.parse(lines.join('\n'));
    expect(doc.violations[0]).toMatchObject({
      path: 'src/panel.tsx',
      before: 1,
      after: 2,
    });
  });
});
