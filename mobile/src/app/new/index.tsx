// CLAUDE-OWNED — New Session sheet (design v2-02, middle phone). Optional params: ?cwd=<folder>&prompt=<text>.
// Mock mode only: ?demo=photos (or ?demo=refused: failed uploads) starts with sample photos attached (screenshots).
import { useLocalSearchParams } from 'expo-router';
import { wantsDemoPhotos } from '@/features/claude/attachments/demo';
import { NewSessionScreen } from '@/features/claude/new-session/NewSessionScreen';

export default function NewSessionRoute() {
  const { cwd, prompt, demo } = useLocalSearchParams<{ cwd?: string; prompt?: string; demo?: string }>();
  return (
    <NewSessionScreen
      initialCwd={typeof cwd === 'string' ? cwd : undefined}
      initialPrompt={typeof prompt === 'string' ? prompt : undefined}
      demoPhotos={wantsDemoPhotos(demo)}
    />
  );
}
