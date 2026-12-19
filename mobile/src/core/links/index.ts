/** Core notification deep links — pcremote:// URLs from Bark open the matching screen (after pairing / Face ID). */
export { parseDeepLink, hrefOf, checkFolderPath, SESSION_ID_RE, APP_SCHEME, type DeepLinkTarget, type DeepLinkResult } from './parse';
export { redirectSystemPath, type SystemPathEvent } from './intent';
export { queueLink, queueRejected, peekLink, takeLink, PENDING_TTL_MS, REJECTED_TTL_MS, type PendingLink } from './pending';
export { openTarget, type Here } from './open';
export { DeepLinkGate, useDeepLinkGate, SECOND_STEP_TTL_MS } from './DeepLinkGate';
