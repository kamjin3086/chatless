/**
 * The execution grant (#324): default off, two levels, and revocation that
 * cancels what is running. The conversation level is an ordinary conversation
 * tool grant, so revoking one conversation must leave the others alone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelScriptJobs,
  isScriptConversationGranted,
  isScriptExecutionEnabled,
  isScriptGloballyGranted,
  scriptConversationGrantKey,
  setScriptConversationEnabled,
  setScriptGlobalEnabled,
} from '../scriptGrant';
import { useConversationAccessStore } from '@/store/conversationAccessStore';
import { useScriptGrantStore } from '@/store/scriptGrantStore';

const probes = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: probes.invoke }));

describe('scriptGrant', () => {
  beforeEach(() => {
    probes.invoke.mockReset();
    probes.invoke.mockResolvedValue(0);
    useConversationAccessStore.setState({ conversations: {}, revisions: {} });
    useScriptGrantStore.setState({
      globalEnabled: false,
      initialized: true,
    });
  });

  it('is off by default and on with either level', async () => {
    expect(isScriptConversationGranted('conv-1')).toBe(false);
    await expect(isScriptExecutionEnabled('conv-1')).resolves.toBe(false);

    await setScriptConversationEnabled('conv-1', true);
    expect(isScriptConversationGranted('conv-1')).toBe(true);
    await expect(isScriptExecutionEnabled('conv-1')).resolves.toBe(true);

    useConversationAccessStore.setState({ conversations: {}, revisions: {} });
    await setScriptGlobalEnabled(true);
    await expect(isScriptGloballyGranted()).resolves.toBe(true);
    await expect(isScriptExecutionEnabled('conv-1')).resolves.toBe(true);
  });

  it('revoking a conversation grant cancels only that conversation', async () => {
    await setScriptConversationEnabled('conv-1', true);
    await setScriptConversationEnabled('conv-2', true);
    probes.invoke.mockClear();

    await setScriptConversationEnabled('conv-1', false);

    expect(isScriptConversationGranted('conv-1')).toBe(false);
    expect(isScriptConversationGranted('conv-2')).toBe(true);
    expect(probes.invoke).toHaveBeenCalledTimes(1);
    expect(probes.invoke).toHaveBeenCalledWith('script_cancel', {
      payload: { conversationId: 'conv-1' },
    });
  });

  it('revoking the global grant cancels every active job', async () => {
    await setScriptGlobalEnabled(true);
    probes.invoke.mockClear();

    await setScriptGlobalEnabled(false);

    expect(useScriptGrantStore.getState().globalEnabled).toBe(false);
    expect(probes.invoke).toHaveBeenCalledWith('script_cancel', {
      payload: {},
    });
  });

  it('uses one conversation grant key for the script tool', () => {
    expect(scriptConversationGrantKey()).toBe(
      JSON.stringify(['script', 'run']),
    );
  });

  it('cancelScriptJobs tolerates a platform without the command', async () => {
    probes.invoke.mockRejectedValue(new Error('not available'));
    await expect(cancelScriptJobs('conv-1')).resolves.toBe(0);
  });
});
