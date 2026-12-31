/**
 * The execution grant (#324): default on for a new install, two levels, and
 * revocation that cancels what is running. The conversation level is an
 * ordinary conversation tool grant, so revoking one conversation must leave
 * the others alone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelScriptJobs,
  isScriptConversationGranted,
  isScriptExecutionEnabled,
  isScriptGloballyGranted,
  revokeConversationGrantsAndCancelScripts,
  scriptConversationGrantKey,
  scriptNetworkConversationGrantKey,
  setScriptConversationEnabled,
  setScriptNetworkConversationEnabled,
  setScriptNetworkGlobalEnabled,
  isScriptNetworkEnabled,
  isScriptNetworkGloballyGranted,
  isScriptNetworkConversationGranted,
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
      globalNetworkEnabled: false,
      initialized: true,
    });
  });

  it('defaults global execution and network grants on for a fresh install', () => {
    const initial = useScriptGrantStore.getInitialState();
    expect(initial.globalEnabled).toBe(true);
    expect(initial.globalNetworkEnabled).toBe(true);
  });

  it('can be disabled and enabled at either level', async () => {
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

  it('keeps network grants independent and revocable', async () => {
    expect(scriptNetworkConversationGrantKey()).toBe(
      JSON.stringify(['script_network', 'run']),
    );
    await expect(isScriptNetworkEnabled('conv-1')).resolves.toBe(false);

    await setScriptConversationEnabled('conv-1', true);
    await expect(isScriptNetworkEnabled('conv-1')).resolves.toBe(false);

    await setScriptNetworkConversationEnabled('conv-2', true);
    await expect(isScriptNetworkEnabled('conv-2')).resolves.toBe(true);
    expect(isScriptNetworkConversationGranted('conv-2')).toBe(true);
    await expect(isScriptExecutionEnabled('conv-2')).resolves.toBe(false);

    probes.invoke.mockClear();
    await setScriptNetworkConversationEnabled('conv-2', false);
    expect(isScriptNetworkConversationGranted('conv-2')).toBe(false);
    expect(probes.invoke).toHaveBeenCalledWith('script_cancel', {
      payload: { conversationId: 'conv-2' },
    });
  });

  it('network is a separate global switch that cancels jobs when revoked', async () => {
    await setScriptNetworkGlobalEnabled(true);
    await expect(isScriptNetworkGloballyGranted()).resolves.toBe(true);
    probes.invoke.mockClear();
    await setScriptNetworkGlobalEnabled(false);
    await expect(isScriptNetworkGloballyGranted()).resolves.toBe(false);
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

  // The approval dialog's mode switch and revoke button, the tool card's
  // conversation-grant undo and the conversation teardown all drop every
  // grant of a conversation through one whole-conversation revoke; each of
  // those paths must not leave a running script alive until its timeout.
  it('the whole-conversation revocation drops the grant and cancels its jobs', async () => {
    await setScriptConversationEnabled('conv-1', true);
    await setScriptConversationEnabled('conv-2', true);
    probes.invoke.mockClear();

    revokeConversationGrantsAndCancelScripts('conv-1');
    await Promise.resolve();

    expect(
      useConversationAccessStore.getState().conversations['conv-1'],
    ).toBeUndefined();
    expect(isScriptConversationGranted('conv-1')).toBe(false);
    expect(isScriptConversationGranted('conv-2')).toBe(true);
    expect(probes.invoke).toHaveBeenCalledTimes(1);
    expect(probes.invoke).toHaveBeenCalledWith('script_cancel', {
      payload: { conversationId: 'conv-1' },
    });
  });

  it('the whole-conversation revocation ignores an empty conversation id', () => {
    probes.invoke.mockClear();

    revokeConversationGrantsAndCancelScripts('');
    revokeConversationGrantsAndCancelScripts('   ');

    // An empty id must not cancel every job on the device.
    expect(probes.invoke).not.toHaveBeenCalled();
  });
});
