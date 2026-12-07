import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useManagedSessionPositions, useManagedSessions } from '@/features/manage-people/api';

const { sessions, positions } = vi.hoisted(() => ({
  sessions: vi.fn(),
  positions: vi.fn(),
}));

vi.mock('@/api/client', () => ({
  api: {
    app: {
      AppManagedActivitiesControllerListSessions: sessions,
      AppManagedActivitiesControllerListSessionPositions: positions,
    },
  },
}));

function paged<T>(items: T[], page: number, pageSize: number) {
  return {
    data: { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, pageSize },
  };
}

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('management selector pagination', () => {
  it('returns the 101st session and the 101st position to the shared selectors', async () => {
    const sessionRows = Array.from({ length: 101 }, (_, i) => ({ sessionId: `s${i + 1}` }));
    const positionRows = Array.from({ length: 101 }, (_, i) => ({ positionId: `p${i + 1}` }));
    sessions.mockImplementation(async (_activityId, { page, pageSize }) =>
      paged(sessionRows, page, pageSize),
    );
    positions.mockImplementation(async (_activityId, _sessionId, { page, pageSize }) =>
      paged(positionRows, page, pageSize),
    );

    const { result } = renderHook(
      () => ({
        sessions: useManagedSessions('activity'),
        positions: useManagedSessionPositions('activity', 's101'),
      }),
      { wrapper: createWrapper() },
    );
    await waitFor(() => {
      expect(result.current.sessions.data).toEqual(sessionRows);
      expect(result.current.positions.data).toEqual(positionRows);
    });
    expect(sessions).toHaveBeenNthCalledWith(2, 'activity', { page: 2, pageSize: 100 });
    expect(positions).toHaveBeenNthCalledWith(2, 'activity', 's101', { page: 2, pageSize: 100 });
  });

  it('does not publish a partial list when page two is denied', async () => {
    const denied = new Error('Permission revoked');
    sessions
      .mockResolvedValueOnce({ data: { items: [{ sessionId: 's1' }], total: 101, pageSize: 100 } })
      .mockRejectedValueOnce(denied);
    const { result } = renderHook(() => useManagedSessions('activity'), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.error).toBe(denied));
    expect(result.current.data).toBeUndefined();
  });
});
