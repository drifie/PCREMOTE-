import { MAX_ATTACHMENTS_PER_MESSAGE } from './attachment-store.ts';

/** JSON schema of `attachmentIds` in POST /sessions and POST /sessions/:id/messages. */

export const ATTACHMENT_ID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

export const attachmentIdsSchema = {
  type: 'array',
  maxItems: MAX_ATTACHMENTS_PER_MESSAGE,
  items: { type: 'string', pattern: ATTACHMENT_ID_PATTERN },
} as const;
