import type { FastifyInstance } from 'fastify';
import type { AttachmentStore } from '../attachments/attachment-store.ts';
import { attachmentIdsSchema } from '../attachments/schema.ts';
import { ApiError } from '../errors.ts';
import { resolveSessionCwd } from '../live/session-cwd.ts';
import type { SessionManager } from '../live/session-manager.ts';
import { TEXT_MAX_CHARS } from '../prompts/types.ts';
import { normalizeText } from '../prompts/validate.ts';
import type { SessionSource } from '../sessions/types.ts';

/**
 * Live chat view (Wave C):
 *   POST /sessions/:id/messages { text, attachmentIds? } — reply into a live session, or resume a
 *     saved one (SDK `resume`) in its original folder.
 *   POST /sessions/:id/stop — interrupt the running turn; status `stopped`.
 * GET /sessions/:id/messages (sessions/routes.ts) merges history with the live messages.
 */

export const SESSION_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$';

export interface ChatDeps {
  manager: SessionManager;
  sessions: SessionSource;
  attachments: AttachmentStore;
  /** Folder check before a resume (tests may replace it); default: must be an existing directory. */
  resolveCwd?: (value: unknown) => Promise<string>;
}

interface SendBody {
  text?: string;
  attachmentIds?: string[];
}

const sessionParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: SESSION_ID_PATTERN } },
} as const;

const notFound = () => new ApiError(404, 'not_found', 'Session not found');

/** Text of a chat message: may be empty only when images are attached. */
function messageText(text: string | undefined, hasImages: boolean): string {
  if (text === undefined || !text.trim()) {
    if (hasImages) return '';
    throw new ApiError(400, 'invalid_text', 'Text must not be empty');
  }
  return normalizeText(text);
}

export function registerChatRoutes(app: FastifyInstance, deps: ChatDeps): void {
  const resolveCwd = deps.resolveCwd ?? ((v: unknown) => resolveSessionCwd(v));

  app.post<{ Params: { id: string }; Body: SendBody }>(
    '/sessions/:id/messages',
    {
      schema: {
        params: sessionParams,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', maxLength: TEXT_MAX_CHARS },
            attachmentIds: attachmentIdsSchema,
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const ids = request.body.attachmentIds ?? [];
      const text = messageText(request.body.text, ids.length > 0);
      const images = ids.length ? await deps.attachments.load(ids) : [];
      const message = { text, ...(images.length ? { images } : {}) };

      // Live: straight into its query. A resume of it still starting: joins it, answered once it
      // is up (or with its error).
      const live = await deps.manager.sendMessage(id, message);
      if (live) return reply.status(202).send(live);

      // Not live: resume the saved session in the folder it ran in.
      const liveState = deps.manager.get(id);
      const saved = await deps.sessions.get(id);
      if (!liveState && !saved) throw notFound();
      const rawCwd = liveState?.cwd ?? saved?.cwd ?? (await deps.sessions.locate(id))?.cwd ?? null;
      if (!rawCwd) throw new ApiError(409, 'cwd_unknown', 'The folder this session ran in is unknown, so it cannot be resumed');
      const cwd = await resolveCwd(rawCwd);
      const title = saved?.title ?? liveState?.title;
      const result = await deps.manager.sendOrResume({ id, cwd, message, ...(title ? { title } : {}) });
      return reply.status(202).send(result);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/sessions/:id/stop',
    { schema: { params: sessionParams } },
    async (request) => {
      const { id } = request.params;
      const status = await deps.manager.interrupt(id);
      if (status) return { id, status };
      if (deps.manager.get(id) || (await deps.sessions.get(id))) {
        throw new ApiError(409, 'not_running', 'This session is not running');
      }
      throw notFound();
    },
  );
}
