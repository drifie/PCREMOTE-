// CLAUDE-OWNED — folder picker inside the New Session sheet. ?path=<current folder> (the picker opens on it).
import { useLocalSearchParams } from 'expo-router';
import { FolderPicker } from '@/features/claude/new-session/FolderPicker';

export default function FolderPickerRoute() {
  const { path } = useLocalSearchParams<{ path?: string }>();
  return <FolderPicker current={typeof path === 'string' && path ? path : undefined} />;
}
