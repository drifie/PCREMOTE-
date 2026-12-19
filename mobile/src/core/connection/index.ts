/** Core live connection — import from '@/core/connection'. Sections use useBusEvent/useConnection from '@/shared/events'. */
export { ReconnectContext } from './reconnect';
export { ConnectionProvider, useCoreInfo, useReconnect, coreInfoKey, type CoreInfo, type ConnectionProviderProps } from './ConnectionProvider';
export { useSetTetherDetail, TetherDetailContext, type TetherDetailControl } from './tether';
export { LiveSocket, backoffDelay, CLOSE_REVOKED, type SocketState, type WebSocketLike, type LiveSocketOptions } from './socket';
export { createEventHub, topicMatches, type EventHub } from './hub';
export { getMockEvents } from './mock-events';
export { refreshAfterReconnect, type ReconnectMeta } from './reconnect-refresh';
