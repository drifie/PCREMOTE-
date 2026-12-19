/** Files section — public pieces other sections may import (e.g. Claude's folder picker). */
export { FilesScreen } from './FilesScreen';
export { FileScreen } from './FileScreen';
export { UploadCapsule } from './components/UploadCapsule';
export { useFolder, useRoots, useFolderCount, useFilesLiveUpdates } from './hooks';
export { filesKeys } from './keys';
export { baseName, parentOf, ancestorsOf, samePath, pathKey } from './paths';
export { iconFor, kindOf, shortcutIcon } from './kinds';
export { showDemoUpload } from './upload/store';
export type { FileEntry, ListResult, RootsResult, DriveInfo, KnownFolder, ListPrefs, SortKey } from './types';
