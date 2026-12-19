/**
 * The top of the file screen: the picture itself for images, an inline player for videos iPhone can play, otherwise
 * the file's icon tile with its extension.
 */
import { Image } from 'expo-image';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatBytes, Icon } from '@/core/ui';
import { useApi } from '@/shared/api';
import { colors, layout, radius, type } from '@/shared/tokens';
import { canPlayVideo, canPreviewImage, iconFor } from '../kinds';
import { fileSource } from '../source';
import type { FileEntry } from '../types';
import { VideoPreview } from './VideoPreview';

export interface FilePreviewProps {
  entry: FileEntry;
  pcName: string | null;
  /** Tap on the picture (opens it full screen in Quick Look). */
  onOpen: () => void;
}

/** Tallest a portrait picture gets before it is letterboxed. */
const MAX_IMAGE_HEIGHT = 440;

function ImagePreview({ entry, onOpen }: { entry: FileEntry; onOpen: () => void }) {
  const api = useApi();
  const [ratio, setRatio] = useState(4 / 3);
  const [failed, setFailed] = useState(false);
  if (failed) return <IconTile entry={entry} />;
  // Same URL as the folder row's thumbnail (versioned by size + date), so a picture seen in the list shows at once
  // from expo-image's cache — and a file changed on the PC gets a fresh one.
  const source = fileSource(api, entry);
  return (
    <Pressable onPress={onOpen} accessibilityRole="imagebutton" accessibilityLabel={`Picture ${entry.name}`} accessibilityHint="Opens it full screen" testID="image-preview">
      {({ pressed }) => (
        <Image
          source={source}
          style={[styles.image, { aspectRatio: ratio, maxHeight: MAX_IMAGE_HEIGHT }, pressed && styles.pressed]}
          contentFit="contain"
          transition={180}
          onLoad={(e) => {
            const { width, height } = e.source ?? {};
            if (width && height) setRatio(Math.max(width / height, 0.6));
          }}
          onError={() => setFailed(true)}
          testID="image-preview-picture"
        />
      )}
    </Pressable>
  );
}

function IconTile({ entry }: { entry: FileEntry }) {
  return (
    <View style={styles.tileWrap} testID="file-tile">
      <View style={styles.tile}>
        <Icon name={iconFor(entry)} size={40} color={colors.text} />
      </View>
      {entry.ext ? <Text style={styles.ext}>{entry.ext.toUpperCase()}</Text> : null}
    </View>
  );
}

export function FilePreview({ entry, pcName, onOpen }: FilePreviewProps) {
  const api = useApi();
  let body;
  if (canPreviewImage(entry)) body = <ImagePreview entry={entry} onOpen={onOpen} />;
  else if (canPlayVideo(entry))
    body = <VideoPreview source={fileSource(api, entry)} name={entry.name} sizeLabel={formatBytes(entry.size ?? 0)} pcName={pcName} />;
  else body = <IconTile entry={entry} />;
  return <View style={styles.hero}>{body}</View>;
}

const styles = StyleSheet.create({
  hero: { paddingHorizontal: layout.side, paddingTop: 8, paddingBottom: 20 },
  image: { width: '100%', borderRadius: radius.card, backgroundColor: colors.fill },
  pressed: { opacity: 0.9 },
  tileWrap: { alignItems: 'center', gap: 10, paddingVertical: 12 },
  tile: { width: 96, height: 96, borderRadius: radius.panel, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center' },
  ext: { ...type.badge, color: colors.text2, letterSpacing: 0.6 },
});
