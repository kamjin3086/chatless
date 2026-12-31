/**
 * The model-facing script tool surface (#325): the tool description is the
 * only place the model learns the `files` host API exists, so every method,
 * the root-name/relative-path rule and the rejection shape must stay in it.
 * A description that drifts away from the engine's `files` global is a
 * discoverability regression no runtime test can see.
 */
import { describe, expect, it } from 'vitest';
import { SCRIPT_RUN_TOOL_DEFINITION } from '../androidScript';

describe('script__run tool definition (#325)', () => {
  it('documents every files host method', () => {
    const description = SCRIPT_RUN_TOOL_DEFINITION.description;
    for (const method of [
      'files.listRoots',
      'files.list',
      'files.read',
      'files.write',
      'files.rename',
      'files.move',
      'files.mkdir',
      'files.delete',
    ]) {
      expect(description).toContain(method);
    }
  });

  it('documents the opt-in network API without claiming fetch is always present', () => {
    const description = SCRIPT_RUN_TOOL_DEFINITION.description;
    expect(description).toContain('fetch(');
    expect(description).toContain('bodyTruncated');
    expect(description).toContain('without that grant');
    expect(description).not.toContain('no network');
  });

  it('states the addressing rule and the rejection shape', () => {
    const description = SCRIPT_RUN_TOOL_DEFINITION.description;
    // Root names and relative name paths only - never URIs or absolute paths.
    expect(description).toContain('relative name path');
    expect(description).toContain('never an absolute path');
    // A rejection carries a stable code, a message and the affected path.
    expect(description).toContain('{ code, message, path }');
    // The pre-#325 "no files outside the workspace" claim is no longer true.
    expect(description).not.toContain('no files outside');
  });
});
