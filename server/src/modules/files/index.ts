import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import type { FastifyInstance } from 'fastify';
import type { ModuleContext, SectionModule } from '../../shared/types.ts';
import { FileBrowser, type FileBrowserOptions } from './browser.ts';
import { DriveGate, isNotResponding } from './drive-gate.ts';
import { probeDrives, type DriveInfo } from './drives.ts';
import { installErrorHandler } from './errors.ts';
import { createPowerShellHiddenReader, noHiddenReader } from './hidden.ts';
import { resolveKnownFolders } from './known-folders.ts';
import { createPowerShellHost, type PowerShellHost } from './powershell.ts';
import { registerBrowserRoutes } from './routes.ts';
import { registerDownloadRoutes } from './download-routes.ts';
import { defaultProtectedFolders } from './protected.ts';
import { Uploader, type UploadFs } from './upload.ts';
import { DEFAULT_MAX_FILES, registerUploadRoutes } from './upload-routes.ts';

/**
 * files section — routes are mounted under /api/files.
 *   Wave B: file browser (GET /roots, /list, /stat). Read-only.
 *   Wave C: download (GET /download — Range, 206/416, RFC 5987 file name),
 *           upload (POST /upload — multipart, temp file + rename, sanitized names, "files.uploaded").
 *
 * Helpers for other parts / sections:
 *   paths.ts  — checkWindowsPath / validateWindowsPath (path validation),
 *               isRealPathInside (confinement that follows junctions; isPathInside is lexical only),
 *               isReservedNameStrict (for names about to be created)
 *   errors.ts — ApiError, fsError
 *   drive-gate.ts — DriveGate: per-drive fs limits so a dead network drive can't drain the threadpool
 *   download.ts — sendFileWithRange(reply, path, opts?) for any section that streams a file (Media)
 *   filename.ts — sanitizeFileName (safe Windows names for files about to be created)
 */

export {
  checkWindowsPath,
  isPathInside,
  isRealPathInside,
  isReservedNameStrict,
  validateWindowsPath,
} from './paths.ts';
export { DriveGate } from './drive-gate.ts';
export { sendFileWithRange, type SendFileOptions } from './download.ts';
export { contentTypeFor } from './mime.ts';
export { parseRange, type RangeResult } from './range.ts';
export { sanitizeFileName } from './filename.ts';
export type { ConflictMode, UploadedFile } from './upload.ts';

/** Largest single uploaded file by default: 32 GiB (long 4K videos from the phone). */
export const DEFAULT_MAX_UPLOAD_BYTES = 32 * 1024 ** 3;

export interface FilesServices {
  browser: FileBrowser;
  /** Per-drive fs limits shared by everything in the section (later parts should use it too). */
  gate: DriveGate;
  uploader: Uploader;
}

export interface FilesUploadOptions {
  /** Injectable fs (tests). */
  fs?: UploadFs;
  /** Largest single file in bytes (default DEFAULT_MAX_UPLOAD_BYTES). */
  maxFileBytes?: number;
  /** Files per request (default 100). */
  maxFiles?: number;
  /** Folders uploads may never go into (default: data dir, the program's folder, Startup folders). */
  protectedFolders?: string[];
  /** An upload that sends nothing for this long is stopped with 408 upload_stalled (default 60 s). */
  idleTimeoutMs?: number;
  /** After an error, bodies up to this size are drained; bigger ones close the connection (default 1 MiB). */
  drainLimitBytes?: number;
}

export interface FilesModuleOptions {
  /** Override the browser's dependencies (tests: fake fs, drives, known folders, hidden reader). */
  browser?: Partial<FileBrowserOptions>;
  /** Runs PowerShell (tests inject a fake so nothing is spawned). */
  powershell?: PowerShellHost;
  /** Home folder used for the fallback shortcut locations. */
  home?: string;
  /** Upload settings / injectable fs. */
  upload?: FilesUploadOptions;
  /** Called once the services exist — lets tests (and later waves) reach them. */
  onReady?: (services: FilesServices) => void;
}

export function createFilesServices(
  ctx: ModuleContext,
  opts: FilesModuleOptions,
  ps: PowerShellHost,
): FilesServices {
  const windows = process.platform === 'win32';
  const hidden = windows ? createPowerShellHiddenReader({ run: ps.run, log: ctx.log }) : noHiddenReader;
  const home = opts.home ?? homedir();
  const gate = opts.browser?.gate ?? new DriveGate();
  // false only for real fs answers (missing, not a folder, denied); a drive that is not responding
  // rethrows, so that shortcut is retried soon instead of vanishing for the whole cache period.
  const isDirectory = (p: string) =>
    gate.run(p, () => stat(p)).then(
      (s) => s.isDirectory(),
      (err: unknown) => {
        if (isNotResponding(err)) throw err;
        return false;
      },
    );
  const lastKnownDrives = new Map<string, DriveInfo>();
  const browser = new FileBrowser({
    hidden,
    drives: () => probeDrives({ gate, lastKnown: lastKnownDrives }),
    knownFolders: () =>
      resolveKnownFolders({ ...(windows ? { run: ps.run } : {}), home, isDirectory, log: ctx.log }),
    ...opts.browser,
    gate,
  });
  const uploader = new Uploader({
    gate,
    ...(opts.upload?.fs ? { fs: opts.upload.fs } : {}),
    maxFileBytes: opts.upload?.maxFileBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
    protectedFolders: opts.upload?.protectedFolders ?? defaultProtectedFolders(ctx.config.dataDir),
    ...(opts.upload?.idleTimeoutMs !== undefined ? { idleTimeoutMs: opts.upload.idleTimeoutMs } : {}),
  });
  return { browser, gate, uploader };
}

export function createFilesModule(opts: FilesModuleOptions = {}): SectionModule {
  const active: Array<{ services: FilesServices; ps: PowerShellHost }> = [];
  return {
    name: 'files',
    async register(app: FastifyInstance, ctx: ModuleContext) {
      const ps = opts.powershell ?? createPowerShellHost();
      const services = createFilesServices(ctx, opts, ps);
      active.push({ services, ps });
      installErrorHandler(app);
      registerBrowserRoutes(app, services.browser);
      registerDownloadRoutes(app, services.gate);
      await registerUploadRoutes(app, services.uploader, ctx.bus, {
        maxFiles: opts.upload?.maxFiles ?? DEFAULT_MAX_FILES,
        ...(opts.upload?.drainLimitBytes !== undefined ? { drainLimitBytes: opts.upload.drainLimitBytes } : {}),
      });
      opts.onReady?.(services);
    },
    async stop() {
      for (const { services, ps } of active) {
        ps.stop();
        services.browser.clear();
      }
      active.length = 0;
    },
  };
}

const filesModule: SectionModule = createFilesModule();

export default filesModule;
