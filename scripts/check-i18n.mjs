/**
 * A hardcoded UI string is a string the next locale cannot reach. This is the ratchet that
 * stops new ones: it counts user-facing hardcoded text per file and fails when a file's count
 * rises above the checked-in baseline. Decreases are always fine - extracting a string to a
 * locale key lowers the number and passes. Baseline updates are deliberate
 * (`--update-baseline`), so growth is a diff a reviewer sees, never a silent one.
 *
 * The metric, and why it is shaped this way (issue #179):
 *   An earlier raw census - every CJK-bearing literal and JSX text node under `src` - counted
 *   5077 + 1556 nodes and was useless as a baseline: it included dev-tools pages, sample data
 *   (`sampleDataInitializer.ts` alone is 251), model-facing prompt text and log strings. The
 *   metric here counts only strings sitting in a render position, and only CJK-bearing ones:
 *     - JSX text nodes (each node counts once, so text split by an expression counts twice);
 *     - display attributes - `title`, `label`, `placeholder`, `alt`, `aria-label`/`ariaLabel`,
 *       `tooltip`, `header`, `heading`, `subtitle`, `summary`, `caption` - including both
 *       branches of a conditional value, but not the key inside `title={t('…')}`;
 *     - strings inside a JSX child expression (conditional children, template children), except
 *       comparison operands (`status === '已完成'` is logic, not render text);
 *     - arguments of toast/alert/confirm calls, including an options `description`;
 *     - object-literal properties under those display names - `{ label: '关闭' }`, in .ts files
 *       too. A standalone `description` is NOT counted: model-facing format text lives there
 *       (`src/lib/mcp/toolInstruction/formats/types.ts`), and only a `description` inside a
 *       toast call is render text.
 *   A template literal counts at most once, whole holes and all. Comments are trivia, never
 *   nodes. `console.*` subtrees are skipped explicitly.
 *
 * Known limits, stated because a gate that overclaims gets ignored:
 *   - The metric is syntactic. A string built in a logic layer and rendered later (an error
 *     message, a validator reason, a callback-built label) is not counted unless it sits in a
 *     render position; `throw new Error('中文')` is deliberately not counted.
 *   - Only CJK-bearing strings count. Hardcoded non-Chinese UI text is invisible to this check;
 *     the product's untranslated surface is Chinese, and an ASCII string in a render position is
 *     more often an identifier, a protocol value or a key than prose.
 *   - A file that cannot be parsed is reported, never counted as 0 - an unparseable file must not
 *     be a way to hide text.
 *
 * Exclusions are a tested list of exact prefixes, not a widening glob: `src/components/dev/`
 * does not swallow `src/components/developer/`. Deleting an entry is a visible diff; the tests
 * in `scripts/__tests__/checkI18n.test.mjs` pin both directions.
 *
 *   node scripts/check-i18n.mjs                  full tree, against the baseline
 *   node scripts/check-i18n.mjs --update-baseline   rewrite the baseline from the tree, printing every delta
 *   node scripts/check-i18n.mjs --staged         judge the git index: changed files only, baseline from the index
 *                                                  (a rename is judged as delete + add, so a moved file's text
 *                                                  is checked at its new path, which starts at zero)
 *   node scripts/check-i18n.mjs --json           machine-readable output
 * Staged mode fails closed: an unreadable or absent baseline in the index stops the check rather
 * than falling back to the worktree copy - the index is what gets committed.
 * Exit 0 when nothing grew and nothing is stale, 1 otherwise.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const BASELINE_FILE = 'scripts/i18n-ui-baseline.json';

/** CJK ideographs: the product's untranslated surface. Fullwidth punctuation alone is not text. */
const CJK = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;

export function hasCJK(text) {
  return CJK.test(String(text));
}

/** Names that are a render slot in both JSX attributes and object literals. */
const DISPLAY_NAMES = new Set([
  'title',
  'label',
  'placeholder',
  'alt',
  'ariaLabel',
  'aria-label',
  'tooltip',
  'header',
  'heading',
  'subtitle',
  'summary',
  'caption',
]);

/** `toast(...)` and the sonner methods that take a message; `dismiss` takes no text. */
const TOAST_FUNCTIONS = new Set(['toast', 'showToast', 'alert', 'confirm']);
const TOAST_METHODS = new Set([
  'success',
  'error',
  'warning',
  'info',
  'message',
  'loading',
  'promise',
  'custom',
]);

const COMPARISON_OPS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/**
 * Excluded surfaces, as exact prefixes. Each one is a place the raw census proved the count
 * belongs somewhere else: dictionaries hold the translated text, dev-tools and admin surfaces
 * are not shipped UI, sample data is fixture content. Neighbours are not caught by these -
 * see the tests.
 */
const EXCLUDED_PATHS = [
  'src/i18n/',
  'src/app/dev-tools/',
  'src/components/dev/',
  'src/components/devtools/',
  'src/lib/dev/',
  'src/lib/__admin__/',
  'src/lib/sampleDataInitializer.ts',
  // Dev-gated settings panels, as exact files: ProviderSettings and ProviderTableRow open the
  // debugger only under isDevelopmentEnvironment(), and SchemaModelQuickPicker is imported by
  // the debugger alone. Neighbours of these names stay scanned - see the tests.
  'src/components/settings/ModelFetchDebugger.tsx',
  'src/components/settings/SchemaModelQuickPicker.tsx',
];

const TEST_PATH = /(^|\/)__tests__\/|\.test\.[jt]sx?$|\.spec\.[jt]sx?$/;

export function isExcludedPath(relPath) {
  const p = String(relPath).replace(/^\.\//, '');
  if (TEST_PATH.test(p)) return true;
  return EXCLUDED_PATHS.some((entry) =>
    entry.endsWith('/') ? p.startsWith(entry) : p === entry,
  );
}

const CTX = { NONE: 0, PROP: 1, LABEL: 2, TOAST: 4, JSX: 8 };

function ctxName(ctx) {
  if (ctx & CTX.PROP) return 'prop';
  if (ctx & CTX.LABEL) return 'label';
  if (ctx & CTX.TOAST) return 'toast';
  return 'jsx-child';
}

function isConsoleCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'console'
  );
}

function isToastCallee(expr) {
  if (ts.isIdentifier(expr)) return TOAST_FUNCTIONS.has(expr.text);
  return (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'toast' &&
    TOAST_METHODS.has(expr.name.text)
  );
}

function propertyNameText(name) {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name)) return name.text;
  return null; // a computed key is not a claim about a display slot
}

/**
 * Count the user-facing hardcoded text of one file.
 *
 * Returns `{ count, findings, parseErrors }`. `findings` carry the line, the render position
 * and a snippet, so a failure can point at the string rather than at a number. `parseErrors`
 * is never empty for a file this check counted as clean by accident.
 */
export function countUiText(relPath, sourceText) {
  const kind = relPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    relPath,
    String(sourceText),
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const parseErrors = (sf.parseDiagnostics || []).map((d) => {
    const { line } = sf.getLineAndCharacterOfPosition(d.start);
    return {
      line: line + 1,
      message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
    };
  });
  const findings = [];

  const lineOf = (node) =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const snippetOf = (node) => {
    const raw = ts.isTemplateExpression(node) ? node.getText(sf) : node.text;
    const flat = String(raw).replace(/\s+/g, ' ').trim();
    return flat.length > 60 ? `${flat.slice(0, 60)}…` : flat;
  };
  const push = (node, kindName) => {
    findings.push({
      line: lineOf(node),
      kind: kindName,
      text: snippetOf(node),
    });
  };

  function containsCJKString(node) {
    let found = false;
    (function walk(n) {
      if (found) return;
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
        if (hasCJK(n.text)) {
          found = true;
          return;
        }
      }
      ts.forEachChild(n, walk);
    })(node);
    return found;
  }

  function templateHasCJK(node) {
    if (hasCJK(node.head.text)) return true;
    for (const span of node.templateSpans) {
      if (hasCJK(span.literal.text)) return true;
      if (containsCJKString(span.expression)) return true;
    }
    return false;
  }

  function visit(node, ctx, parent) {
    if (isConsoleCall(node)) return; // log strings are not UI, and never become a finding
    // A styled-jsx block is CSS, not render text. The tag name lives on the opening element
    // for <style>…</style>, and on the node itself for <style />.
    const jsxTagName = ts.isJsxElement(node)
      ? node.openingElement.tagName
      : ts.isJsxSelfClosingElement(node)
        ? node.tagName
        : null;
    if (
      jsxTagName &&
      ts.isIdentifier(jsxTagName) &&
      jsxTagName.text === 'style'
    ) {
      return;
    }
    if (ts.isJsxText(node)) {
      if (hasCJK(node.text)) push(node, 'jsx-text');
      return;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (ctx && hasCJK(node.text)) push(node, ctxName(ctx));
      return;
    }
    if (ts.isTemplateExpression(node)) {
      // One template literal is one UI string, holes and all; when it counts, its holes are
      // covered by that count and are not visited again.
      if (ctx && templateHasCJK(node)) {
        push(node, ctxName(ctx));
        return;
      }
      for (const span of node.templateSpans) visit(span.expression, ctx, node);
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      COMPARISON_OPS.has(node.operatorToken.kind)
    ) {
      return; // `status === '已完成'` compares, it does not render
    }
    if (ts.isJsxAttribute(node)) {
      const name = ts.isIdentifier(node.name) ? node.name.text : '';
      const next = DISPLAY_NAMES.has(name) ? ctx | CTX.PROP : ctx;
      if (node.initializer) visit(node.initializer, next, node);
      return;
    }
    if (ts.isJsxExpression(node)) {
      const isChild =
        parent && (ts.isJsxElement(parent) || ts.isJsxFragment(parent));
      const next = isChild ? ctx | CTX.JSX : ctx;
      if (node.expression) visit(node.expression, next, node);
      return;
    }
    if (ts.isCallExpression(node) && isToastCallee(node.expression)) {
      for (const arg of node.arguments) visit(arg, ctx | CTX.TOAST, node);
      return;
    }
    if (ts.isPropertyAssignment(node)) {
      const propName = propertyNameText(node.name);
      if (propName && DISPLAY_NAMES.has(propName)) {
        // A display name claims its own value, not the inside of a nested object: a JSON
        // schema for a model tool puts its prose under `title`, and that is not render text.
        // A display-named property nested deeper is caught by its own rule when reached.
        const nestedStructure =
          ts.isObjectLiteralExpression(node.initializer) ||
          ts.isArrayLiteralExpression(node.initializer);
        visit(node.initializer, nestedStructure ? ctx : ctx | CTX.LABEL, node);
        return;
      }
    }
    ts.forEachChild(node, (child) => visit(child, ctx, node));
  }

  visit(sf, CTX.NONE, null);
  return { count: findings.length, findings, parseErrors };
}

/**
 * Compare the tree against the baseline. `current` maps a scanned path to
 * `{ count, findings }`; `baseline` maps a recorded path to a count. A path the baseline has
 * never recorded starts at zero - a component that had no hardcoded text keeps that property
 * until someone decides otherwise on purpose.
 */
export function diffCounts(current, baseline) {
  const violations = [];
  for (const [filePath, entry] of Object.entries(current)) {
    const before = Number(baseline[filePath] ?? 0);
    if (entry.count > before) {
      violations.push({
        path: filePath,
        before,
        after: entry.count,
        findings: entry.findings,
      });
    }
  }
  const stale = Object.keys(baseline)
    .filter((p) => !(p in current))
    .sort();
  return { violations, stale };
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function gitShow(root, file) {
  try {
    // stdio keeps git's own fatal errors (e.g. "path not in index") out of the report; the
    // failure is this function's answer, not noise the reader has to filter.
    return execFileSync('git', ['show', `:${file}`], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

/** Tracked source files under src, NUL-separated so odd names survive. */
function trackedSourceFiles(root) {
  return git(root, ['ls-files', '-z', '--', 'src'])
    .split('\0')
    .filter((f) => f && /\.(ts|tsx)$/.test(f) && !isExcludedPath(f))
    .sort();
}

function scanTree(root, read) {
  const files = trackedSourceFiles(root);
  const current = {};
  const unparsed = [];
  for (const file of files) {
    const text = read(file);
    if (text === null) {
      unparsed.push({
        path: file,
        line: 0,
        message: 'could not read the file',
      });
      continue;
    }
    const { count, findings, parseErrors } = countUiText(file, text);
    current[file] = { count, findings };
    for (const err of parseErrors) unparsed.push({ path: file, ...err });
  }
  return { current, unparsed, files };
}

function readBaselineFile(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, BASELINE_FILE), 'utf8');
  } catch {
    return { doc: null, error: null }; // absent is its own answer
  }
  try {
    const doc = JSON.parse(text);
    if (doc && typeof doc.counts === 'object' && doc.counts !== null)
      return { doc, error: null };
    return { doc: null, error: 'has no counts object' };
  } catch {
    return { doc: null, error: 'is not valid JSON' };
  }
}

function reportViolations(write, violations) {
  write(
    `check-i18n: ${violations.length} file(s) hold more user-facing text than the baseline records`,
  );
  for (const v of violations) {
    write(`  ${v.path}: ${v.before} → ${v.after} (+${v.after - v.before})`);
    for (const f of v.findings) {
      write(`    ${v.path}:${f.line} [${f.kind}] ${f.text}`);
    }
  }
}

function reportStale(write, stale) {
  write('check-i18n: baseline entries no longer describe a scanned file');
  for (const p of stale) write(`  ${p} (deleted, or matched an exclusion)`);
}

function reportUnparsed(write, unparsed) {
  write('check-i18n: could not parse, so could not count');
  for (const u of unparsed) write(`  ${u.path}:${u.line} ${u.message}`);
}

const REMEDY =
  'Extract the strings to locale keys (the scheme is documented in src/i18n/types.ts), or refresh the baseline deliberately: pnpm check:i18n --update-baseline';

/**
 * The pre-commit mode. The index is what git is about to commit, so every judgment reads from
 * it: the changed files (`--diff-filter=ACM`, NUL-separated), their contents (`git show :file`),
 * and the baseline itself - a raised count only passes when the raised baseline is what is
 * staged. A staged deletion of a recorded file makes the baseline stale, which is reported here
 * rather than left for CI.
 */
function runStaged(root, write, json) {
  const baselineText = gitShow(root, BASELINE_FILE);
  let baseline = null;
  let baselineError;
  if (baselineText === null) {
    baselineError = `no baseline in the git index - ${BASELINE_FILE} must be committed`;
  } else {
    try {
      const parsed = JSON.parse(baselineText);
      if (
        parsed &&
        typeof parsed.counts === 'object' &&
        parsed.counts !== null
      ) {
        baseline = parsed.counts;
      } else {
        baselineError = `the staged ${BASELINE_FILE} has no counts object`;
      }
    } catch {
      baselineError = `the staged ${BASELINE_FILE} is not valid JSON`;
    }
  }
  if (baseline === null) {
    // Fail closed: the index is what gets committed, so the worktree copy is not consulted.
    if (json)
      write(
        JSON.stringify(
          { violations: [], stale: [], unparsed: [], baselineError },
          null,
          2,
        ),
      );
    else write(`check-i18n: ${baselineError}`);
    return 1;
  }

  // --no-renames: a rename would otherwise arrive as one R entry that --diff-filter=ACM
  // skips, letting a moved file's text through unjudged. Split into delete + add, the new
  // path is checked against a zero default and the old path makes its baseline entry stale.
  const staged = git(root, [
    'diff',
    '--cached',
    '--no-renames',
    '--name-only',
    '--diff-filter=ACM',
    '-z',
  ])
    .split('\0')
    .filter(Boolean)
    .filter((f) => /\.(ts|tsx)$/.test(f) && !isExcludedPath(f));
  const deleted = git(root, [
    'diff',
    '--cached',
    '--no-renames',
    '--name-only',
    '--diff-filter=D',
    '-z',
  ])
    .split('\0')
    .filter(Boolean);

  const current = {};
  const unparsed = [];
  for (const file of staged) {
    const text = gitShow(root, file);
    if (text === null) {
      unparsed.push({
        path: file,
        line: 0,
        message: 'could not read the staged file',
      });
      continue;
    }
    const { count, findings, parseErrors } = countUiText(file, text);
    current[file] = { count, findings };
    for (const err of parseErrors) unparsed.push({ path: file, ...err });
  }
  const { violations } = diffCounts(current, baseline);
  const stale = deleted.filter((f) => f in baseline).sort();

  if (json) {
    write(JSON.stringify({ violations, stale, unparsed }, null, 2));
  } else {
    if (violations.length) reportViolations(write, violations);
    if (stale.length) reportStale(write, stale);
    if (unparsed.length) reportUnparsed(write, unparsed);
    if (!violations.length && !stale.length && !unparsed.length) {
      write(
        `check-i18n: ${staged.length} staged source file(s) judged against the index baseline - nothing grew`,
      );
    } else {
      write(REMEDY);
    }
  }
  return violations.length || stale.length || unparsed.length ? 1 : 0;
}

function runUpdate(root, write, json) {
  const { current, unparsed } = scanTree(root, (file) => {
    try {
      return fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      return null;
    }
  });
  if (unparsed.length) {
    if (json) write(JSON.stringify({ unparsed }, null, 2));
    else reportUnparsed(write, unparsed);
    write(
      `check-i18n: refusing to write a baseline over files that could not be parsed`,
    );
    return 1;
  }
  const baselineRead = readBaselineFile(root);
  const previous = baselineRead.doc?.counts ?? {};
  if (baselineRead.error) {
    write(
      `check-i18n: note - the existing baseline ${baselineRead.error}; deltas are reported against an empty one`,
    );
  }
  const counts = {};
  for (const [file, entry] of Object.entries(current)) {
    if (entry.count > 0) counts[file] = entry.count;
  }
  const sorted = Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const doc = { generatedAt: new Date().toISOString(), counts: sorted };
  const baselinePath = path.join(root, BASELINE_FILE);
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, `${JSON.stringify(doc, null, 2)}\n`);

  if (json) {
    write(JSON.stringify({ written: BASELINE_FILE, counts: sorted }, null, 2));
    return 0;
  }
  write(`check-i18n: baseline written to ${BASELINE_FILE}`);
  for (const file of Object.keys(sorted)) {
    const before = previous[file] ?? 0;
    if (before !== sorted[file])
      write(`  ${file}: ${before} → ${sorted[file]}`);
  }
  for (const file of Object.keys(previous)) {
    if (!(file in sorted)) write(`  ${file}: ${previous[file]} → removed`);
  }
  const total = Object.values(sorted).reduce((a, b) => a + b, 0);
  write(
    `  ${Object.keys(sorted).length} file(s) hold user-facing text, ${total} strings recorded`,
  );
  return 0;
}

export function main(
  args,
  {
    root = process.cwd(),
    write = (line) => process.stdout.write(line + '\n'),
  } = {},
) {
  if (args.includes('--staged'))
    return runStaged(root, write, args.includes('--json'));
  if (args.includes('--update-baseline'))
    return runUpdate(root, write, args.includes('--json'));

  const { current, unparsed } = scanTree(root, (file) => {
    try {
      return fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      return null;
    }
  });
  const baselineRead = readBaselineFile(root);
  if (baselineRead.doc === null) {
    const reason = baselineRead.error
      ? `the baseline at ${BASELINE_FILE} ${baselineRead.error}`
      : `no baseline at ${BASELINE_FILE} - create it deliberately: pnpm check:i18n --update-baseline`;
    if (args.includes('--json'))
      write(JSON.stringify({ baselineError: reason, unparsed }, null, 2));
    else write(`check-i18n: ${reason}`);
    return 1;
  }
  const { violations, stale } = diffCounts(current, baselineRead.doc.counts);

  if (args.includes('--json')) {
    write(JSON.stringify({ violations, stale, unparsed }, null, 2));
  } else {
    if (violations.length) reportViolations(write, violations);
    if (stale.length) reportStale(write, stale);
    if (unparsed.length) reportUnparsed(write, unparsed);
    if (!violations.length && !stale.length && !unparsed.length) {
      const files = Object.keys(baselineRead.doc.counts).length;
      const total = Object.values(baselineRead.doc.counts).reduce(
        (a, b) => a + b,
        0,
      );
      write(
        `check-i18n: ${files} file(s) hold user-facing hardcoded text (${total} strings recorded); baseline matches, nothing grew`,
      );
    } else {
      write(REMEDY);
    }
  }
  return violations.length || stale.length || unparsed.length ? 1 : 0;
}

if (process.argv[1] && process.argv[1].endsWith('check-i18n.mjs')) {
  process.exit(main(process.argv.slice(2)));
}
