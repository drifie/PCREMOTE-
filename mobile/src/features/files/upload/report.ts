/** What to tell the user when an upload ends (a toast), and friendlier wording for the PC's upload errors. */
import { errorMessage, type ToastInput } from '@/core/ui';
import { ApiError } from '@/shared/api';
import { countOf, type UploadNoun } from './labels';
import type { UploadOutcome } from './run';

export function uploadErrorMessage(error: unknown, pcName?: string | null): string {
  const pc = pcName || 'the PC';
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'protected_folder':
        return 'Uploads into this folder aren’t allowed.';
      case 'insufficient_storage':
        return `There isn’t enough free space on ${pc}.`;
      case 'file_too_large':
        return 'It’s larger than the PC accepts.';
      case 'is_a_directory':
        return 'A folder already has that name.';
      case 'already_exists':
        return 'A file with that name already exists.';
      case 'access_denied':
        return 'Windows doesn’t allow saving into this folder.';
      case 'not_found':
        return 'The folder was moved or deleted on the PC.';
      case 'not_a_directory':
        return 'The upload target isn’t a folder.';
      case 'upload_stalled':
        return 'The upload stalled — keep the app open until it finishes.';
      case 'file':
        return 'The file couldn’t be read on this iPhone.';
      case 'file_prepare':
        return 'Couldn’t prepare it for upload. Is this iPhone’s storage full?';
      default:
        break;
    }
  }
  return errorMessage(error, pcName);
}

/**
 * The toast for a finished upload, or null when everything arrived (the capsule shows the checkmark then).
 * `count` = files picked.
 */
export function uploadReport(outcome: UploadOutcome, count: number, noun: UploadNoun, folder: string, pcName?: string | null): ToastInput | null {
  const saved = outcome.saved.length;
  if (outcome.cancelled) {
    return {
      tone: 'info',
      title: 'Upload stopped',
      message: saved ? `${saved} of ${countOf(count, noun)} saved to ${folder}.` : 'Nothing was saved on the PC.',
    };
  }
  const reason = outcome.stoppedBy
    ? uploadErrorMessage(outcome.stoppedBy, pcName)
    : outcome.failures.length
      ? `${outcome.failures[0].name}: ${uploadErrorMessage(outcome.failures[0].error, pcName)}${outcome.failures.length > 1 ? ` (+${outcome.failures.length - 1} more)` : ''}`
      : null;
  if (reason === null) return saved ? null : { tone: 'error', title: `Couldn’t upload ${countOf(count, noun)}` };
  if (!saved) return { tone: 'error', title: `Couldn’t upload ${countOf(count, noun)}`, message: reason };
  return { tone: 'error', title: `Uploaded ${saved} of ${countOf(count, noun)}`, message: reason };
}
