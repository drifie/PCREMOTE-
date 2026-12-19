/** The Files tab: no `path` → "This PC"; a path → that folder. */
import { FolderScreen } from './FolderScreen';
import { RootsScreen } from './RootsScreen';

export function FilesScreen({ path }: { path?: string | string[] | null }) {
  const p = Array.isArray(path) ? path[0] : path;
  return p ? <FolderScreen key={p} path={p} /> : <RootsScreen />;
}
