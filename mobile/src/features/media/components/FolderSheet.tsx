/**
 * Folders sheet (from the "…" button): limit the gallery to one folder (GET /api/media/folders, cover thumbnails),
 * or show everything; library status and "Rescan folders on LAPTOP" (POST /api/media/refresh) at the bottom.
 * iOS: a native page sheet (swipe down to close).
 */
import { FlatList, Modal, Platform, StyleSheet, Text, View } from 'react-native';
import { ErrorState, Grabber, Icon, ListRow, PillButton, SheetHeader, SkeletonRows, formatAgo, toast, useInsets, errorMessage } from '@/core/ui';
import { useApi } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { colors, layout, type } from '@/shared/tokens';
import { baseName, countLabel, coverSource } from '../grid';
import { useMediaFolders, useRescan } from '../hooks';
import type { MediaFolder, MediaStatus } from '../types';

export interface FolderSheetProps {
  visible: boolean;
  /** Selected folder path (null = all). */
  selected: string | null;
  status: MediaStatus | undefined;
  onSelect: (folder: MediaFolder | null) => void;
  onClose: () => void;
}

export function FolderSheet({ visible, selected, status, onSelect, onClose }: FolderSheetProps) {
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} testID="media-folder-sheet">
      {visible ? <FolderSheetBody selected={selected} status={status} onSelect={onSelect} onClose={onClose} /> : null}
    </Modal>
  );
}

function FolderSheetBody({ selected, status, onSelect, onClose }: Omit<FolderSheetProps, 'visible'>) {
  const api = useApi();
  const insets = useInsets();
  const { pcName } = useConnection();
  const folders = useMediaFolders();
  const rescan = useRescan();
  const pc = pcName ?? 'your PC';
  const check = <Icon name="checkmark" size={17} color={colors.accent} weight="semibold" accessibilityLabel="Selected" />;

  const onRescan = () => {
    rescan.mutate(undefined, {
      onSuccess: (r) => toast.info(r?.status === 'already_running' ? 'Already updating' : 'Rescanning folders', `New photos and videos on ${pc} will appear shortly.`),
      onError: (e) => toast.error('Couldn’t rescan', errorMessage(e, pcName)),
    });
  };

  const allRow = (
    <ListRow
      icon="photo.on.rectangle"
      title="All photos & videos"
      subtitle={status ? countLabel(status.photoCount, status.videoCount) : null}
      trailing={selected === null ? check : null}
      accessibilityLabel={`All photos and videos${status ? `, ${countLabel(status.photoCount, status.videoCount)}` : ''}${selected === null ? ', selected' : ''}`}
      onPress={() => onSelect(null)}
      testID="media-folder-all"
    />
  );

  const unavailable = status?.roots.filter((r) => !r.available) ?? [];
  const refreshing = !!status?.refreshing || rescan.isPending;
  const footer = (
    <View style={styles.footer}>
      {unavailable.map((r) => (
        <Text key={r.path} style={styles.warn}>{`${baseName(r.path)} (${r.path}) isn’t available on ${pc}.`}</Text>
      ))}
      {status?.truncated ? <Text style={styles.warn}>Some files aren’t shown: the library is larger than the PC’s limit.</Text> : null}
      {status ? (
        <Text style={styles.caption} testID="media-library-status">
          {refreshing
            ? `Updating library on ${pc}…`
            : `${status.count.toLocaleString('en-US')} items${status.refreshedAt ? ` · updated ${formatAgo(status.refreshedAt)}` : ''}`}
        </Text>
      ) : null}
      <PillButton
        title={`Rescan folders on ${pc}`}
        icon="arrow.clockwise"
        variant="link"
        onPress={onRescan}
        loading={rescan.isPending}
        disabled={refreshing}
        testID="media-rescan"
      />
    </View>
  );

  let body;
  if (folders.isPending) {
    body = (
      <>
        {allRow}
        <SkeletonRows count={4} leading />
      </>
    );
  } else if (folders.isError) {
    body = (
      <>
        {allRow}
        <ErrorState error={folders.error} pcName={pcName} title="Couldn’t load folders" onRetry={() => folders.refetch()} retrying={folders.isRefetching} />
      </>
    );
  } else {
    body = (
      <FlatList
        data={folders.data}
        keyExtractor={(f) => f.path}
        ListHeaderComponent={allRow}
        ListFooterComponent={footer}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        renderItem={({ item }) => {
          const on = selected !== null && selected.toLowerCase() === item.path.toLowerCase();
          return (
            <ListRow
              thumb={coverSource(api, item.coverId)}
              title={item.name}
              subtitle={countLabel(item.photoCount, item.videoCount)}
              trailing={on ? check : null}
              accessibilityLabel={`${item.name}, ${countLabel(item.photoCount, item.videoCount)}${on ? ', selected' : ''}`}
              onPress={() => onSelect(item)}
              testID={`media-folder-${item.name}`}
            />
          );
        }}
        testID="media-folder-list"
      />
    );
  }

  return (
    <View style={styles.sheet}>
      {Platform.OS !== 'web' ? <Grabber /> : null}
      <SheetHeader title="Folders" onClose={onClose} />
      {folders.isSuccess ? body : (
        <View>
          {body}
          {footer}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.canvas },
  footer: { paddingHorizontal: layout.side, paddingTop: 20, alignItems: 'center', gap: 6 },
  caption: { ...type.caption, color: colors.text3, textAlign: 'center' },
  warn: { ...type.caption, color: colors.text2, textAlign: 'center' },
});
