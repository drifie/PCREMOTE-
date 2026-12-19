/**
 * Names of the temp files an upload writes into the target folder (see upload.ts). Kept in its own
 * module so the File browser can hide them without importing the uploader.
 */

export const UPLOAD_TEMP_PREFIX = '.pcr-upload-';
export const UPLOAD_TEMP_SUFFIX = '.part';

/** True for the temp files an upload in progress (or a crashed one) leaves in a folder. */
export function isUploadTempName(name: string): boolean {
  return name.startsWith(UPLOAD_TEMP_PREFIX) && name.endsWith(UPLOAD_TEMP_SUFFIX);
}
