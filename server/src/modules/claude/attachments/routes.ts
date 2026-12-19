import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.ts';
import type { AttachmentStore, ReceivedUpload } from './attachment-store.ts';

/** POST /attachments — one image (multipart) from the phone → `{ id, … }` (Wave C · Attach from phone). */

/** Largest upload accepted before conversion (iPhone HEIC/ProRAW-sized JPEGs fit easily). */
export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;

const tooLarge = () => new ApiError(413, 'payload_too_large', `The image is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);

export async function registerAttachmentRoutes(app: FastifyInstance, store: AttachmentStore): Promise<void> {
  // Own sub-scope: the multipart parser only applies to this route. Core may register it globally
  // one day — then it is inherited and not registered twice.
  await app.register(async (scope) => {
    if (!scope.hasContentTypeParser('multipart/form-data')) {
      await scope.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10, parts: 20 } });
    }

    scope.post('/attachments', async (request, reply) => {
      if (!request.isMultipart()) {
        throw new ApiError(415, 'unsupported_media_type', 'Send the image as multipart/form-data');
      }
      let upload: ReceivedUpload | null = null;
      try {
        // Read the whole body: exactly one file part, streamed straight to a temp file (never
        // buffered in memory); other (text) fields are ignored.
        for await (const part of request.parts({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10, parts: 20 } })) {
          if (part.type !== 'file') continue;
          if (upload) {
            part.file.resume();
            throw new ApiError(413, 'payload_too_large', 'Send one image per request');
          }
          upload = await store.receive(part.file);
          if (upload.truncated) throw tooLarge();
        }
        if (!upload) throw new ApiError(400, 'no_file', 'No image in the request');
      } catch (err) {
        if (upload) await store.discard(upload);
        if (err instanceof ApiError) throw err;
        const code = (err as { code?: string }).code;
        if (code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
        if (code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT' || code === 'FST_FIELDS_LIMIT') {
          throw new ApiError(413, 'payload_too_large', 'Send one image per request');
        }
        throw new ApiError(400, 'invalid_request', 'The upload could not be read');
      }
      const info = await store.save(upload);
      return reply.status(201).send(info);
    });
  });
}
