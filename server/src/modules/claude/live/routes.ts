import type { FastifyInstance } from 'fastify';
import type { AttachmentStore } from '../attachments/attachment-store.ts';
import { attachmentIdsSchema } from '../attachments/schema.ts';
import { ApiError } from '../errors.ts';
import type { PromptLibrary } from '../prompts/prompt-library.ts';
import { CWD_MAX_CHARS, TEXT_MAX_CHARS } from '../prompts/types.ts';
import { normalizeText } from '../prompts/validate.ts';
import { resolveSessionCwd } from './session-cwd.ts';
import type { SessionManager } from './session-manager.ts';
import type { StartSessionInput } from './types.ts';

/** POST /sessions — starts a new live Claude session (Wave B · New session). */

const UUID = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

export interface NewSessionDeps {
  manager: SessionManager;
  prompts: PromptLibrary;
  /** Images attached from the phone (attachmentIds); without it attachmentIds are rejected. */
  attachments?: AttachmentStore;
  /** Folder check (tests may replace it); default: must be an existing directory. */
  resolveCwd?: (value: unknown) => Promise<string>;
  log?: { warn(obj: object, msg: string): void };
}

export function registerNewSessionRoutes(app: FastifyInstance, deps: NewSessionDeps): void {
  const resolveCwd = deps.resolveCwd ?? ((v: unknown) => resolveSessionCwd(v));

  app.post<{ Body: StartSessionInput }>(
    '/sessions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['cwd', 'prompt'],
          additionalProperties: false,
          properties: {
            cwd: { type: 'string', minLength: 1, maxLength: CWD_MAX_CHARS },
            prompt: { type: 'string', minLength: 1, maxLength: TEXT_MAX_CHARS },
            promptId: { type: 'string', pattern: UUID },
            attachmentIds: attachmentIdsSchema,
          },
        },
      },
    },
    async (request, reply) => {
      const { promptId } = request.body;
      const cwd = await resolveCwd(request.body.cwd);
      let prompt: string;
      try {
        prompt = normalizeText(request.body.prompt);
      } catch (err) {
        if (err instanceof ApiError) throw new ApiError(400, 'invalid_prompt', err.message.replace(/^Text/, 'Prompt'));
        throw err;
      }
      if (promptId && !(await deps.prompts.get(promptId))) {
        throw new ApiError(404, 'prompt_not_found', 'Saved prompt not found');
      }

      const ids = request.body.attachmentIds ?? [];
      if (ids.length && !deps.attachments) throw new ApiError(400, 'attachment_not_found', 'Attachments are not available');
      const images = ids.length && deps.attachments ? await deps.attachments.load(ids) : [];

      const started = await deps.manager.start({
        cwd,
        prompt,
        ...(promptId ? { promptId } : {}),
        ...(images.length ? { images } : {}),
      });

      if (promptId) {
        try {
          await deps.prompts.markUsed(promptId);
        } catch (err) {
          // The session is running; a failed bookkeeping write must not turn that into an error.
          (deps.log ?? request.log).warn({ err, promptId }, 'claude: could not mark the prompt as used');
        }
      }
      return reply.status(201).send(started);
    },
  );
}
