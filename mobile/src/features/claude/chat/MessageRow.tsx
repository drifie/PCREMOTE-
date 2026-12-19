/**
 * One chat row (design v2-01, middle phone): you = neutral bubble on the right; Claude = plain prose; tool calls =
 * collapsed rows; system notes ("Interrupted by user") = a quiet centred caption. Unsent messages show their state.
 */
import { Image } from 'expo-image';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '@/core/ui';
import { photoCount, photosLabel } from '../attachments/model';
import { colors, layout, radius, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import type { SessionMessage } from '../types';
import type { ChatItem, PendingMessage } from './model';
import { RichText } from './RichText';
import { ToolRow } from './ToolRow';

/** Space above a row: tool rows stack tightly, everything else breathes. */
export function gapAbove(item: ChatItem, older: ChatItem | undefined): number {
  if (!older) return 8;
  const role = (i: ChatItem) => (i.kind === 'pending' ? 'user' : i.message.role);
  if (role(item) === 'tool' && role(older) === 'tool') return 8;
  if (role(item) === 'tool' || role(older) === 'tool') return 14;
  return 20;
}

/** Photos sent from this phone, right-aligned above the bubble. */
function SentPhotos({ uris, dim = false, testID }: { uris: readonly string[]; dim?: boolean; testID?: string }) {
  return (
    <View style={[styles.photos, dim && styles.sending]} accessible accessibilityRole="image" accessibilityLabel={photosLabel(uris.length)} testID={testID}>
      {uris.map((uri, i) => (
        <Image key={`${uri}-${i}`} source={{ uri }} style={styles.photo} contentFit="cover" accessibilityIgnoresInvertColors />
      ))}
    </View>
  );
}

/** A photo-only message from the transcript (the PC keeps "[Image]" / "[N images]", not the pictures). */
function PhotoBubble({ count, testID }: { count: number; testID?: string }) {
  return (
    <View style={[styles.bubble, styles.photoBubble]} accessible accessibilityLabel={`${photosLabel(count)} sent`} testID={testID}>
      <Icon name="photo" size={16} color={colors.text2} />
      <Text style={styles.photoText}>{photosLabel(count)}</Text>
    </View>
  );
}

function UserBubble({ text, images, testID }: { text: string; images?: readonly string[]; testID?: string }) {
  const count = photoCount(text);
  const hasPhotos = !!images?.length;
  return (
    <View style={styles.userWrap}>
      {hasPhotos ? <SentPhotos uris={images!} testID={testID ? `${testID}-photos` : undefined} /> : null}
      {count !== null ? (
        hasPhotos ? null : <PhotoBubble count={count} testID={testID} />
      ) : (
        <View style={styles.bubble} testID={testID}>
          <Text style={styles.userText} selectable>
            {text}
          </Text>
        </View>
      )}
    </View>
  );
}

function PendingBubble({ pending, onRetry }: { pending: PendingMessage; onRetry: (p: PendingMessage) => void }) {
  const failed = pending.state === 'failed';
  const photos = pending.images?.map((i) => i.uri) ?? [];
  const label = [pending.text, photos.length ? photosLabel(photos.length) : ''].filter(Boolean).join(', ');
  return (
    <Pressable
      onPress={failed ? () => onRetry(pending) : undefined}
      disabled={!failed}
      accessibilityRole={failed ? 'button' : undefined}
      accessibilityLabel={failed ? `${label}. Not sent. ${pending.error ?? ''}` : `${label}. Sending`}
      accessibilityHint={failed ? 'Sends it again' : undefined}
      testID={`pending-${pending.localId}`}
      style={styles.userWrap}
    >
      {photos.length ? <SentPhotos uris={photos} dim={!failed} /> : null}
      {pending.text ? (
        <View style={[styles.bubble, !failed && styles.sending]}>
          <Text style={styles.userText}>{pending.text}</Text>
        </View>
      ) : null}
      {failed ? (
        <View style={styles.failedRow}>
          <Icon name="exclamationmark.circle" size={13} color={colors.red} weight="semibold" />
          <Text style={styles.failedText} numberOfLines={2}>
            Not sent · Tap to try again
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function Message({ message, images }: { message: SessionMessage; images?: readonly string[] }) {
  switch (message.role) {
    case 'user':
      return <UserBubble text={message.text} images={images} testID={`msg-${message.id}`} />;
    case 'assistant':
      return (
        <View style={styles.claude}>
          <RichText text={message.text} testID={`msg-${message.id}`} />
        </View>
      );
    case 'tool':
      return (
        <View style={styles.tool}>
          <ToolRow message={message} />
        </View>
      );
    default:
      return (
        <Text style={styles.system} testID={`msg-${message.id}`}>
          {message.text}
        </Text>
      );
  }
}

export interface MessageRowProps {
  item: ChatItem;
  gap: number;
  onRetry: (p: PendingMessage) => void;
  /** Local photos of a message sent from this phone in this visit (the transcript doesn't keep them). */
  images?: readonly string[];
}

export const MessageRow = memo(function MessageRow({ item, gap, onRetry, images }: MessageRowProps) {
  return (
    <View style={{ paddingTop: gap }}>
      {item.kind === 'pending' ? <PendingBubble pending={item.pending} onRetry={onRetry} /> : <Message message={item.message} images={images} />}
    </View>
  );
});

const styles = StyleSheet.create({
  userWrap: { alignItems: 'flex-end', paddingLeft: 64, paddingRight: layout.side - 4 },
  bubble: { backgroundColor: colors.fill, borderRadius: radius.chip + 2, paddingHorizontal: 14, paddingVertical: 10 },
  sending: { opacity: 0.55 },
  photos: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, marginBottom: 6 },
  photo: { width: 92, height: 92, borderRadius: 16, backgroundColor: colors.fill },
  photoBubble: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  photoText: { ...type.body, color: colors.text2, fontWeight: '500' },
  userText: { ...type.body, lineHeight: 22, color: colors.text, letterSpacing: -0.1 },
  failedRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 5 },
  failedText: { ...type.caption, fontSize: 12, color: TEXT_COLORS.red, fontWeight: '500' },
  claude: { paddingLeft: layout.side + 8, paddingRight: layout.side + 8 },
  tool: { paddingHorizontal: layout.side - 4 },
  system: { ...type.caption, color: colors.text3, textAlign: 'center', paddingHorizontal: 40 },
});
