import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #273 moved the model list to strictly on demand: a request happens when the
 * user asked for one - the enable switch, the refresh button, the panel - and not
 * because a screen happened to mount or open. That rule is structural, so it is
 * patrolled in the source rather than remembered: no fetch from inside an effect,
 * nothing in the chat chooser at all, and the swept "refresh the interesting
 * providers automatically" vocabulary stays gone.
 */
const SRC = join(__dirname, '..', '..', '..'); // src/

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === '__tests__') continue;
      out.push(...sourceFiles(p));
    } else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const lineOf = (src: string, index: number): number =>
  src.slice(0, index).split('\n').length;

/** Comments gone, so their punctuation cannot move a scanner off the code. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"])\/\/.*$/gm, '$1');
}

/**
 * The body of every effect in a file, found by brace depth from the `useEffect(`
 * opener. Braces - not parentheses - are counted: JSX braces balance, while a
 * stray bracket in a string would move a paren scanner off the real boundary.
 */
function effectBodies(src: string): Array<{ line: number; text: string }> {
  const code = stripComments(src);
  const out: Array<{ line: number; text: string }> = [];
  const re = /\b(?:React\.)?(?:useEffect|useLayoutEffect)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    let depth = 0;
    let opened = false;
    for (let i = match.index + match[0].length - 1; i < code.length; i++) {
      if (code[i] === '{') {
        depth += 1;
        opened = true;
      } else if (code[i] === '}') {
        depth -= 1;
        if (opened && depth === 0) {
          out.push({
            line: lineOf(code, match.index),
            text: code.slice(match.index, i + 1),
          });
          break;
        }
      }
    }
  }
  return out;
}

const FETCH_CALL = /\b(?:fetchIfNeeded|refreshAutoProviders)\s*\(/g;

describe('where a model request may come from', () => {
  it('no component pulls the model list because it mounted', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(join(SRC, 'components'))) {
      const src = readFileSync(file, 'utf-8');
      for (const effect of effectBodies(src)) {
        const calls = [...effect.text.matchAll(FETCH_CALL)];
        for (const call of calls) {
          offenders.push(
            `${relative(SRC, file)}: the effect at line ${effect.line} calls ${call[1]}`,
          );
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('the chat model chooser never fetches a model list', () => {
    // Opening the chooser is not asking for anything: it reads what is stored.
    const chooser = readFileSync(
      join(SRC, 'components/chat/ModelSelector.tsx'),
      'utf-8',
    );

    expect([
      ...chooser.matchAll(
        /\bfetchIfNeeded\b|\brefreshAutoProviders?\b|\bproviderModelService\b/g,
      ),
    ]).toEqual([]);
  });

  it('the settings model list has no fetch of its own', () => {
    // The settings row is an entry into the shared panel, not a second fetch
    // button: a pull raised here toasts "refreshed" even when the answer needs
    // confirmation, and the list moves only when the panel asks for it.
    const list = stripComments(
      readFileSync(
        join(SRC, 'components/settings/ProviderModelList.tsx'),
        'utf-8',
      ),
    );

    expect([...list.matchAll(/\bfetchIfNeeded\b/g)]).toEqual([]);
  });

  it('saving a provider URL or config does not pull the model list', () => {
    // A saved URL re-checks connectivity, but #273 keeps the model list out
    // of the save path: the list moves only when the shared panel asks for
    // it, never because an endpoint was edited.
    const offenders: string[] = [];
    const scans: Array<[string, RegExp]> = [
      [
        'hooks/useProviderManagement.ts',
        /\brefreshOllamaModels\b|\bfetchIfNeeded\b/g,
      ],
      [
        'lib/provider/usecases/UpdateProviderConfig.ts',
        /\bwithModels\b|\bfetchIfNeeded\b/g,
      ],
    ];
    for (const [rel, re] of scans) {
      const src = stripComments(readFileSync(join(SRC, rel), 'utf-8'));
      for (const m of src.matchAll(re)) offenders.push(`${rel}: ${m[0]}`);
    }

    expect(offenders).toEqual([]);
  });

  it('the status sweep and single refresh do not pull the model list on their own', () => {
    // The all-provider and single-provider status paths stay status-only:
    // the opt-in fetches belong to the panel and the first-enable exception.
    const offenders: string[] = [];
    const scans: Array<[string, RegExp]> = [
      ['lib/provider/ProviderService.ts', /\bfetchIfNeeded\b/g],
      ['store/providerStore.ts', /\bwithModels\s*:\s*true\b/g],
    ];
    for (const [rel, re] of scans) {
      const src = stripComments(readFileSync(join(SRC, rel), 'utf-8'));
      for (const m of src.matchAll(re)) offenders.push(`${rel}: ${m[0]}`);
    }

    expect(offenders).toEqual([]);
  });

  it('the auto-refresh vocabulary is gone with the policy it served', () => {
    // `refreshAutoProviders` decided which providers were "interesting enough" to
    // pull on their own. Nothing gets to decide that any more, so the name may not
    // come back as a half-measure.
    const leftovers: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const src = readFileSync(file, 'utf-8');
      if (/\brefreshAutoProvider/.test(src))
        leftovers.push(relative(SRC, file));
    }

    expect(leftovers).toEqual([]);
  });
});
