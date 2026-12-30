import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it, expect, vi } from 'vitest';
import { DefaultStarButton } from '../DefaultStarButton';

vi.stubGlobal('React', React);
it('shows a touch-sized hollow star without hover and a filled default', () => {
  const star = (isDefault: boolean) =>
    renderToStaticMarkup(
      createElement(DefaultStarButton, {
        alwaysVisible: true,
        isDefault,
        setLabel: 'Set',
        clearLabel: 'Clear',
        onToggle: vi.fn(),
      }),
    );
  expect(star(false)).not.toContain('opacity-0');
  expect(star(false)).toContain('size-11');
  expect(star(true)).toContain('fill-yellow-400');
});

it('wires the starter provider and draft to the same thinking control as an open chat', () => {
  const source = (name: string) =>
    readFileSync(resolve(__dirname, '../' + name + '.tsx'), 'utf8');
  expect(source('EmptyChatView')).toContain(
    'currentProviderName={providerName}',
  );
  expect(source('EmptyChatView')).toContain('onDraftChange={onDraftChange}');
  expect(source('ThinkingLevelSwitch')).toContain('alwaysVisible={mobile}');
});
