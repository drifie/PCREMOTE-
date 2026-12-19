// PC-OWNED — the pc tab's stack.
import { Stack } from 'expo-router';

export default function PCLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
