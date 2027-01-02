import { describe, expect, it } from 'vitest';
import { buildCapabilityBoundaryBlock } from '../platformContext';

const content = (input: Parameters<typeof buildCapabilityBoundaryBlock>[0]) =>
  buildCapabilityBoundaryBlock(input).content;

describe('capability boundary guidance', () => {
  it('states web search is unavailable from the signal, without a bypass', () => {
    const text = content({ webSearchEnabled: false, isAndroid: false });
    expect(text).toContain('Web search is not available');
    expect(text).toContain('Do not claim to have searched');
    expect(text).toContain('bypass the disabled search');
    expect(text).toContain('say so plainly');
    expect(text).toContain('relevant next step');
    expect(text).not.toContain('script');
  });

  it('states web search availability when the signal says so', () => {
    const text = content({ webSearchEnabled: true, isAndroid: false });
    expect(text).toContain('Web search is available');
    expect(text).not.toContain('Web search is not available');
    expect(text).toContain('never invent live data');
  });

  it('distinguishes script execution from the independent network grant', () => {
    const text = content({
      webSearchEnabled: false,
      isAndroid: true,
      scriptExecution: true,
      scriptNetwork: false,
    });
    expect(text).toContain('Script execution is enabled');
    expect(text).toContain('separate grant');
    expect(text).toContain('fetch requires both');
    expect(text).toContain('Script network access is not enabled');
    expect(text).not.toContain('Script network access is enabled');
  });

  it('does not assert unknown script grants', () => {
    const text = content({ webSearchEnabled: false, isAndroid: true });
    expect(text).toContain('not confirmed');
    expect(text).not.toContain('Script execution is enabled');
    expect(text).not.toContain('Script execution is not enabled');
    expect(text).not.toContain('Script network access is enabled');
  });

  it('keeps a network grant from implying scripts can run', () => {
    const text = content({
      webSearchEnabled: false,
      isAndroid: true,
      scriptExecution: false,
      scriptNetwork: true,
    });
    expect(text).toContain('Script execution is not enabled');
    expect(text).toContain('network grant alone does not make fetch available');
  });
});
