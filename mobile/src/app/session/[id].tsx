// CLAUDE-OWNED — the chat with one Claude session (full screen, pushed over the tabs). Deep link: /session/<id>.
// Mock mode only: ?demo=photos (or ?demo=refused: failed uploads) starts with sample photos in the composer (screenshots).
import { useLocalSearchParams } from 'expo-router';
import { wantsDemoPhotos } from '@/features/claude/attachments/demo';
import { ChatScreen } from '@/features/claude/chat/ChatScreen';

export default function SessionRoute() {
  const { id, demo } = useLocalSearchParams<{ id: string; demo?: string }>();
  const sessionId = typeof id === 'string' ? id : '';
  // key: a resume that comes back under a new id replaces the route — start that chat fresh.
  return <ChatScreen key={sessionId} id={sessionId} demoPhotos={wantsDemoPhotos(demo)} />;
}
