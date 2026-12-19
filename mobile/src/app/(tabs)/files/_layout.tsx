// Files-OWNED — the files tab's stack. Live refresh on uploads is subscribed here once for every Files screen, and the
// floating upload capsule sits over the whole stack (an upload keeps going while you browse other folders).
import { Stack } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { UploadCapsule, useFilesLiveUpdates } from '@/features/files';

export default function FilesLayout() {
  useFilesLiveUpdates();
  return (
    <View style={styles.root}>
      <Stack screenOptions={{ headerShown: false }} />
      <UploadCapsule />
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
