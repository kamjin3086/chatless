import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { renderInlineReferencesForOverlay } from '../inlineReferenceHighlight';

it('decorates references without changing their text or glyph advances', () => {
  const text = '/android-file-work  检查 @github 和 /skill-1\n中文混排 123\n';
  const nodes = renderInlineReferencesForOverlay(text);
  const html = renderToStaticMarkup(
    createElement(React.Fragment, null, ...nodes),
  );
  expect(html.replace(/<[^>]*>/g, '')).toBe(text);
  expect(html).toContain('bg-emerald-100/80');
  expect(html).toContain('bg-violet-100/80');
  const tokens = nodes.filter((node) => typeof node !== 'string');
  expect(tokens).toHaveLength(3);
  for (const node of tokens) {
    if (!React.isValidElement<React.HTMLAttributes<HTMLSpanElement>>(node)) {
      throw new Error('Expected a highlight span');
    }
    expect(node.type).toBe('span');
    expect(Object.keys(node.props.style ?? {}).sort()).toEqual([
      'borderRadius',
      'boxShadow',
    ]);
    expect(node.props.className).not.toMatch(
      /font-|tracking-|inline-block|\bp[xylr]?-|\bm[xylr]?-/,
    );
  }
});
