/**
 * Android composer clearance for multiline text (regression).
 *
 * Root cause: the shared `composerTextLayout` reserved `pb-9` (36px) below the
 * last line, but Android controls are 44px tall (the `min-height: 2.75rem`
 * touch-target floor in globals.css) and the send button sits at `bottom-1`, so
 * they reach 48px up. A one-line draft stayed clear on its own line box; a
 * second line's text bottom landed inside the controls' vertical zone.
 *
 * Fix (static, no per-keystroke measurement): Android gets `pb-12` (48px) and
 * the left toolbar moves to `bottom-1` like the send button, both in the shared
 * textarea/mirror layout. The empty composer is slightly taller (the two-line
 * floor now includes the 48px padding), which is accepted to keep typing free
 * of layout jumps. Desktop, autosize, safe-area insets and the max-height cap
 * are unchanged.
 *
 * Source gates, same shape as composerHeightStaysStill.test.ts (no layout
 * engine exists in this repo's tests); the floor arithmetic is a real unit test.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { composerFloor } from '../inputHeight';

const COMPOSER = path.resolve(__dirname, '../ChatInput.tsx');
const composerSource = () => readFileSync(COMPOSER, 'utf8');

describe('the two-line floor with the Android bottom padding', () => {
  it('measures 48px of bottom padding into the floor, desktop keeps 36px', () => {
    // 20px line box, pt-2.5 (10px): 2 * 20 + 10 + 48 on Android, + 36 desktop.
    expect(
      composerFloor({
        lineHeight: '20px',
        fontSize: '14px',
        paddingTop: '10px',
        paddingBottom: '48px',
      }),
    ).toBe(98);
    expect(
      composerFloor({
        lineHeight: '20px',
        fontSize: '14px',
        paddingTop: '10px',
        paddingBottom: '36px',
      }),
    ).toBe(86);
  });
});

describe('the shared textarea/mirror layout', () => {
  it('picks bottom padding by platform in both the textarea and the mirror', () => {
    const source = composerSource();
    // Exactly two call sites: the highlight mirror and the textarea.
    expect(source.match(/android \? "pb-12" : "pb-9"/g)).toHaveLength(2);
    const mirror = source.slice(
      source.indexOf('data-composer-overlay'),
      source.indexOf('<textarea'),
    );
    expect(mirror).toContain('android ? "pb-12" : "pb-9"');
    const textarea = source.slice(source.indexOf('<textarea'));
    expect(textarea).toContain('android ? "pb-12" : "pb-9"');
    // No unconditional bottom padding left in the shared layout string.
    expect(source).not.toMatch(/const composerTextLayout = '[^']*pb-\d+/);
  });

  it('aligns the Android left toolbar with the send button at bottom-1', () => {
    const source = composerSource();
    expect(source).toMatch(
      /absolute left-2 sm:left-3[^"]*"[^}]*android \? "bottom-1" : "bottom-2\.5"/,
    );
    expect(source).toContain('android ? "bottom-1" : "bottom-2.5"');
    expect(source).toContain('data-composer-send');
  });

  it('keeps height autosizing to a single measurement with no padding writes', () => {
    const source = composerSource();
    expect(source.match(/textarea\.scrollHeight/g)).toHaveLength(1);
    expect(source).not.toContain('textarea.style.paddingBottom');
    expect(source).toContain('composerFloor(');
    expect(source).toContain('composerMaxHeight(');
    expect(source).toContain('textarea.style.maxHeight');
  });
});
