// SETTINGS-OWNED — the settings sheet's stack (presented as a form sheet by the root layout).
import { Stack } from 'expo-router';

export default function SettingsLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
