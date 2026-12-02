import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  CommentCheckUnavailable,
  commentPairMentions,
  commentSymbolMentions,
  findMissingSymbols,
  main,
} from '../comment-symbols.mjs';

/**
 * Two review rounds in a row caught the same class: a comment that names a symbol which
 * does not exist. One of them told the reader to "call `normalizeModelParameters` when a
 * complete bag is needed" - a function the same PR had deleted. CODING_STANDARDS calls this
 * overstated evidence; it is also mechanical enough that no reviewer should ever have to
 * spot it again.
 */
describe('what a comment promises', () => {
  it('collects the camelCase names a comment says the code has', () => {
    const lines = [
      ' * call `normalizeModelParameters` when a complete bag is needed',
      '  // `resolveSendParameters` folds the one-shot in',
      ' * prose about `auto` and `medium` is not a symbol',
      '  const temperature = 1; // not a comment-only mention: code line',
      ' * `sanitizeParameterPatch` cleans; `getProviderConfig` looks up',
    ];
    expect(commentSymbolMentions(lines).sort()).toEqual([
      'getProviderConfig',
      'normalizeModelParameters',
      'resolveSendParameters',
      'sanitizeParameterPatch',
    ]);
  });

  it('reports the names nothing defines', () => {
    const found = findMissingSymbols(
      ['normalizeModelParameters', 'getProviderConfig'],
      (name) => name === 'getProviderConfig',
    );
    expect(found).toEqual(['normalizeModelParameters']);
  });

  it('says which file made the promise, so it can be fixed', () => {
    const written = [];
    const code = main(['src/types/model-params.ts'], {
      read: () => [
        ' * call `normalizeModelParameters` when a complete bag is needed',
      ],
      exists: () => false,
      write: (line) => written.push(line),
    });
    expect(code).toBe(1);
    expect(written.join('\n')).toContain('normalizeModelParameters');
    expect(written.join('\n')).toContain('src/types/model-params.ts');
  });

  it('passes on a repo where every promise is kept', () => {
    const written = [];
    const code = main(['src/lib/model-parameters.ts'], {
      read: () => [' * `sanitizeParameterPatch` drops what it cannot trust'],
      exists: () => true,
      write: (line) => written.push(line),
    });
    expect(code).toBe(0);
    expect(written).toEqual([]);
  });
});

it('reports a missing docs file at the comment line, not globs or directories', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-docs-'));
  try {
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'docs', 'present.md'), '# Present');
    const written = [];
    const result = main(['src/example.ts'], {
      root,
      read: () => [
        'const x = "`docs/not-a-comment.md`";',
        '// See `docs/present.md`, `docs/*.md`, and `docs/adr/`.',
        ' * Moved from `docs/missing.md`.',
      ],
      write: (line) => written.push(line),
    });
    expect(result).toBe(1);
    expect(written[0]).toBe(
      'src/example.ts:3: references missing file `docs/missing.md`',
    );
    expect(written).toHaveLength(2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('a check that cannot run does not get to accuse anybody', () => {
  it('exits 2 when the lookup itself is broken, not 1 on every comment', async () => {
    // grep missing from PATH is the realistic case: "no match" and "no grep" would otherwise
    // look identical, and the hook would blame every comment in the tree for a missing tool.
    const { main } = await import('../comment-symbols.mjs');
    const written = [];
    const code = main(['src/a.ts'], {
      read: () => [' * `sanitizeParameterPatch` drops what it cannot trust'],
      exists: () => {
        throw new CommentCheckUnavailable(
          'grep is not available, so symbol promises cannot be checked',
        );
      },
      write: (line) => written.push(line),
    });
    expect(code).not.toBe(0);
    expect(written.join('\n')).toContain('cannot be checked');
  });
});

describe('a mention is not a definition', () => {
  it('does not let the doc that tells the story certify the stale pointer', async () => {
    // check-quoted names below are the point, not an oversight: comment-symbols:ignore
    // The first version grepped the bare name anywhere, so `normalizeModelParameters` - the
    // deleted function this check exists to catch - was found in the maintenance note about
    // it, in the check's own header, and in this file's fixtures. The check could never have
    // failed on its own motivating case.
    const { definesSymbol } = await import('../comment-symbols.mjs');
    const onlyComment =
      'docs/agents/maintenance.md: * call `normalizeModelParameters` when needed';
    expect(definesSymbol('normalizeModelParameters', onlyComment)).toBe(false);
    expect(
      definesSymbol(
        'sanitizeParameterPatch',
        'src/lib/model-parameters.ts:export function sanitizeParameterPatch(raw) {',
      ),
    ).toBe(true);
    expect(definesSymbol('getProviderConfig', '')).toBe(false);
  });
});

/**
 * A comment naming `module.member` makes a second kind of promise, and the bare-name rule is
 * blind to it: a backticked span with a dot matches neither NAME nor nothing at all. The case
 * this exists for is a member renamed inside its own module while a comment kept the old
 * spelling - a grep for the bare word finds it somewhere else and waves the comment through.
 */
describe('a comment that names a member of a module', () => {
  it('collects dotted promises and leaves what is not a claim about this tree', () => {
    const lines = [
      ' * `assembly.isPlatformEnabled` gates the group',
      ' * a hostname like `example.invalidHostName` is not a promise',
      ' * `Promise.resolve` and `package.json` are too small to claim',
      ' * quoting the case (comment-symbols:ignore): `assembly.isPlatformEnabled`',
      'const dotted = "`assembly.inCodeIsNotAComment`";',
    ];
    expect(
      commentPairMentions(lines).map((p) => `${p.moduleName}.${p.member}`),
    ).toEqual(['assembly.isPlatformEnabled', 'example.invalidHostName']);
  });

  it('reports a member the module does not have, at the file that said it', () => {
    const written = [];
    const code = main(['src/lib/builtin.ts'], {
      read: () => [
        ' * `assembly.isPlatformEnabled` is how it was called before',
      ],
      exists: () => true,
      resolvePair: () => false,
      write: (line) => written.push(line),
    });
    expect(code).toBe(1);
    expect(written.join('\n')).toContain('assembly.isPlatformEnabled');
    expect(written.join('\n')).toContain('src/lib/builtin.ts');
  });

  it('reads the member out of the file the left half names', () => {
    // End to end, against a tree: `assembly.ts` defines one of the two spellings, so only the
    // other one is stale. The module index comes from `git ls-files`, so the fixture is a repo.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-pairs-'));
    try {
      fs.mkdirSync(path.join(root, 'src/lib'), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'src/lib', 'assembly.ts'),
        'export function isExtensionEnabled(): boolean {\n  return true;\n}\n',
      );
      fs.writeFileSync(
        path.join(root, 'src/lib', 'builtin.ts'),
        [
          '/**',
          ' * `assembly.isExtensionEnabled` is the live spelling.',
          ' * `assembly.isPlatformEnabled` is what the comment used to say.',
          ' */',
          'export const id = 1;',
          '',
        ].join('\n'),
      );
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['add', '-A'], { cwd: root });
      const written = [];
      const code = main(['src/lib/builtin.ts'], {
        root,
        exists: () => true,
        write: (line) => written.push(line),
      });
      expect(code).toBe(1);
      expect(written.join('\n')).toContain('assembly.isPlatformEnabled');
      expect(written.join('\n')).not.toContain('assembly.isExtensionEnabled');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
