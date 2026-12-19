/**
 * Test helper: render any screen/component with the shared providers (mock API, mock events,
 * connection, react-query) — no Core needed. ORCHESTRATOR-OWNED.
 *
 *   const t = await renderWithApp(<SessionsScreen />, { mocks: claudeMocks });   // RNTL 14: render is async
 *   await t.findByText('portfolio-site');
 *   await act(() => t.events.emit('claude.session.status', { id: 'x', status: 'running' }));
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { ApiContext } from './api';
import { ConnectionContext, EventsContext, type ConnectionInfo } from './events';
import { createMockClient, createMockEvents, type MockHandlers } from './mock';

export interface RenderWithAppOptions {
  mocks?: MockHandlers;
  connection?: Partial<ConnectionInfo>;
}

export async function renderWithApp(ui: ReactElement, opts: RenderWithAppOptions = {}) {
  const client = createMockClient(opts.mocks ?? {});
  const events = createMockEvents();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  const connection: ConnectionInfo = { state: 'online', pcName: 'LAPTOP', detail: null, ...opts.connection };
  const result = await render(
    <QueryClientProvider client={queryClient}>
      <ApiContext.Provider value={client}>
        <EventsContext.Provider value={events}>
          <ConnectionContext.Provider value={connection}>{ui}</ConnectionContext.Provider>
        </EventsContext.Provider>
      </ApiContext.Provider>
    </QueryClientProvider>,
  );
  return { ...result, client, events, queryClient };
}
