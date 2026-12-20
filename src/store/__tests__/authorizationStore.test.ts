import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthorizationStore } from '../authorizationStore';

const pending = (
  onApprove: (decision?: string) => void,
  onReject: () => void,
  overrides: { id?: string; messageId?: string; conversationId?: string } = {},
) => ({
  id: 'run:card',
  messageId: 'run',
  server: 'filesystem',
  tool: 'write_file',
  createdAt: Date.now(),
  onApprove,
  onReject,
  ...overrides,
});

describe('authorization store decisions', () => {
  beforeEach(() => {
    useAuthorizationStore.setState({ pendingAuthorizations: new Map() });
  });

  it('forwards the requested grant duration to the waiting call', () => {
    const onApprove = vi.fn();
    useAuthorizationStore.getState().addPendingAuthorization(pending(onApprove, vi.fn()) as never);

    expect(useAuthorizationStore.getState().approveAuthorization('run:card', 'unrestricted')).toBe(true);

    expect(onApprove).toHaveBeenCalledWith('unrestricted');
    expect(useAuthorizationStore.getState().hasPendingAuthorization('run:card')).toBe(false);
  });

  it('defaults to a one-off approval', () => {
    const onApprove = vi.fn();
    useAuthorizationStore.getState().addPendingAuthorization(pending(onApprove, vi.fn()) as never);

    useAuthorizationStore.getState().approveAuthorization('run:card');

    expect(onApprove).toHaveBeenCalledWith('once');
  });

  it('reports a stale approval instead of silently approving', () => {
    expect(useAuthorizationStore.getState().approveAuthorization('missing', 'always')).toBe(false);
  });
});

describe('authorization store conversation-scoped rejection', () => {
  beforeEach(() => {
    useAuthorizationStore.setState({ pendingAuthorizations: new Map() });
  });

  it('rejects only the approvals of the named conversation', () => {
    const rejectedA = vi.fn();
    const rejectedB = vi.fn();
    useAuthorizationStore.getState().addPendingAuthorization(
      pending(vi.fn(), rejectedA, { id: 'a:card', messageId: 'run-a', conversationId: 'conv-a' }) as never,
    );
    useAuthorizationStore.getState().addPendingAuthorization(
      pending(vi.fn(), rejectedB, { id: 'b:card', messageId: 'run-b', conversationId: 'conv-b' }) as never,
    );

    useAuthorizationStore.getState().rejectAuthorizationsByConversationId('conv-a');

    expect(rejectedA).toHaveBeenCalledTimes(1);
    expect(rejectedB).not.toHaveBeenCalled();
    expect(useAuthorizationStore.getState().hasPendingAuthorization('a:card')).toBe(false);
    expect(useAuthorizationStore.getState().hasPendingAuthorization('b:card')).toBe(true);
  });

  it('rejects every pending approval for the clear-all route', () => {
    const rejectedA = vi.fn();
    const rejectedB = vi.fn();
    useAuthorizationStore.getState().addPendingAuthorization(
      pending(vi.fn(), rejectedA, { id: 'a:card', messageId: 'run-a', conversationId: 'conv-a' }) as never,
    );
    useAuthorizationStore.getState().addPendingAuthorization(
      pending(vi.fn(), rejectedB, { id: 'b:card', messageId: 'run-b' }) as never,
    );

    useAuthorizationStore.getState().rejectAllAuthorizations();

    expect(rejectedA).toHaveBeenCalledTimes(1);
    expect(rejectedB).toHaveBeenCalledTimes(1);
    expect(useAuthorizationStore.getState().pendingAuthorizations.size).toBe(0);
  });

  it('survives a rejecting callback without leaving the approval registered', () => {
    useAuthorizationStore.getState().addPendingAuthorization(
      pending(vi.fn(), () => { throw new Error('callback blew up'); }, { id: 'a:card', conversationId: 'conv-a' }) as never,
    );

    expect(() => useAuthorizationStore.getState().rejectAuthorizationsByConversationId('conv-a')).not.toThrow();
    expect(useAuthorizationStore.getState().hasPendingAuthorization('a:card')).toBe(false);
  });
});
