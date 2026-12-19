// PC-OWNED — Screen Peek (full-screen dark modal). Optional params: /pc-screen?zoom=2.5&x=0.4&y=0.45 opens zoomed in.
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { parseViewParams, ScreenPeek } from '@/features/pc';

export default function PcScreenRoute() {
  const params = useLocalSearchParams<{ zoom?: string; x?: string; y?: string }>();
  const [initialView] = useState(() => parseViewParams(params));
  return <ScreenPeek initialView={initialView} />;
}
