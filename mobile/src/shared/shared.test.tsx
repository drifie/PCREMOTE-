import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { ApiError, useApi } from './api';
import { useBusEvent } from './events';
import { createMockClient, matchMock } from './mock';
import { act } from '@testing-library/react-native';
import { renderWithApp } from './testing';
import { useState } from 'react';

test('matchMock: params and method', () => {
  const h = { 'GET /api/x/:id/messages': () => 1 };
  expect(matchMock(h, 'GET', '/api/x/a%20b/messages')?.params).toEqual({ id: 'a b' });
  expect(matchMock(h, 'POST', '/api/x/1/messages')).toBeNull();
  expect(matchMock(h, 'GET', '/api/x/1')).toBeNull();
});

test('mock client: unknown route is ApiError 404', async () => {
  const c = createMockClient({});
  await expect(c.get('/api/nope')).rejects.toBeInstanceOf(ApiError);
});

function Demo() {
  const api = useApi();
  const q = useQuery({ queryKey: ['demo'], queryFn: () => api.get<{ name: string }>('/api/demo', { query: { a: 1 } }) });
  const [last, setLast] = useState('none');
  useBusEvent('demo', (e) => setLast(e.topic));
  return <Text>{`${q.data?.name ?? 'loading'} / ${last}`}</Text>;
}

test('renderWithApp wires api + events', async () => {
  const t = await renderWithApp(<Demo />, { mocks: { 'GET /api/demo': (r) => ({ name: `hi ${r.query.a}` }) } });
  await t.findByText('hi 1 / none');
  await act(() => t.events.emit('demo.ping', {}));
  await t.findByText('hi 1 / demo.ping');
});
