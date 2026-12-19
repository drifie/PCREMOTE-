// Files-OWNED — a file's details: /files/file?path=…
import { useLocalSearchParams } from 'expo-router';
import { FilesScreen, FileScreen } from '@/features/files';

export default function FileRoute() {
  const { path } = useLocalSearchParams<{ path?: string }>();
  const p = Array.isArray(path) ? path[0] : path;
  // No path (bad link): show This PC instead of an empty screen.
  return p ? <FileScreen path={p} /> : <FilesScreen />;
}
