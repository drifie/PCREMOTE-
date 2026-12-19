/**
 * Folder picker inside the New Session sheet (new/folder): browse the PC's folders over the Files API and pick
 * the one Claude works in. Opens ON the current folder (its name is the title, its subfolders are listed), so
 * "Use this folder" (the one primary action) always picks exactly the folder in the title. ‹ goes up one level —
 * where the current folder shows ticked among its siblings — up to "This PC" (places + drives), then back to New Session.
 */
import { router } from 'expo-router';
import { useCallback, useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import { EmptyState, ErrorState, formatBytes, Icon, ListRow, PillButton, SheetHeader, SheetScreen, SkeletonRows, useInsets, type IconName } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { colors, layout, type } from '@/shared/tokens';
import { pickFolder } from './handoff';
import { folderName, parentFolder, sameFolder } from './model';
import { useFolderList, useRoots } from './useFolders';

export interface FolderPickerProps {
  /** The folder chosen so far: the picker opens on it (and ticks it when browsing its parent). */
  current?: string;
}

interface Row {
  key: string;
  name: string;
  path: string;
  icon: IconName;
  meta?: string;
}

const PLACE_ICONS: Record<string, IconName> = {
  desktop: 'desktopcomputer',
  documents: 'doc.text',
  downloads: 'arrow.down.circle',
  pictures: 'photo',
  videos: 'film',
};

function leave() {
  if (router.canGoBack()) router.back();
  else router.replace('/new');
}

export function FolderPicker({ current }: FolderPickerProps) {
  const insets = useInsets();
  const { pcName } = useConnection();
  const [path, setPath] = useState<string | null>(() => current ?? null);
  const atRoots = path === null;
  const roots = useRoots(atRoots);
  const list = useFolderList(path);

  const up = () => {
    if (atRoots) leave();
    else setPath(list.parent ?? parentFolder(path));
  };

  const use = () => {
    if (!path) return;
    pickFolder(path);
    leave();
  };

  let rows: Row[] = [];
  if (atRoots && roots.data) {
    rows = [
      ...roots.data.shortcuts.map((s) => ({ key: `place-${s.id}`, name: s.name, path: s.path, icon: PLACE_ICONS[s.id] ?? 'folder' })),
      ...roots.data.drives.map((d) => ({
        key: `drive-${d.path}`,
        name: d.name,
        path: d.path,
        icon: 'internaldrive' as IconName,
        meta: d.freeBytes !== null ? `${formatBytes(d.freeBytes)} free` : undefined,
      })),
    ];
  } else if (!atRoots) {
    rows = list.folders.map((f) => ({ key: f.path, name: f.name, path: f.path, icon: 'folder' }));
  }

  const q = atRoots ? roots : list;
  const renderItem = useCallback(
    ({ item, index }: { item: Row; index: number }) => {
      const ticked = sameFolder(item.path, current);
      return (
        <ListRow
          title={item.name}
          icon={item.icon}
          meta={item.meta}
          trailing={ticked ? <Icon name="checkmark" size={16} color={colors.accent} weight="semibold" /> : undefined}
          chevron
          separator={index < rows.length - 1}
          separatorInsetRight={layout.side}
          onPress={() => setPath(item.path)}
          accessibilityLabel={ticked ? `${item.name}, current folder` : item.name}
          accessibilityHint="Opens the folder"
          testID={`folder-${item.name}`}
        />
      );
    },
    [current, rows.length],
  );

  let empty: ReactElement;
  if (q.isPending) empty = <SkeletonRows count={6} leading />;
  else if (q.isError) empty = <ErrorState error={q.error} pcName={pcName} title="Couldn’t open this folder" onRetry={() => q.refetch()} retrying={q.isRefetching} />;
  else empty = <EmptyState icon="folder" title="No folders here" message="You can still start Claude in this folder." />;

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  // The folder in the title could not be opened (deleted/renamed, refused, drive not responding): don't hand a
  // path back that Start would only reject with cwd_not_found — the owner goes ‹ up or retries instead.
  const unusable = !atRoots && list.isError && !list.data;

  return (
    <SheetScreen
      scroll={false}
      testID="folder-picker"
      header={<SheetHeader title={atRoots ? 'This PC' : folderName(path)} onBack={up} />}
    >
      {path ? (
        <Text style={styles.path} numberOfLines={1} ellipsizeMode="head" testID="folder-path">
          {path}
        </Text>
      ) : null}
      <FlatList
        style={styles.flex}
        data={rows}
        keyExtractor={(r) => r.key}
        renderItem={renderItem}
        ListEmptyComponent={empty}
        onEndReached={() => {
          if (!atRoots && hasNextPage && !isFetchingNextPage) fetchNextPage();
        }}
        onEndReachedThreshold={0.6}
        ListFooterComponent={isFetchingNextPage ? <ActivityIndicator style={styles.more} color={colors.text3} /> : undefined}
        contentContainerStyle={styles.listContent}
      />
      {atRoots ? null : (
        <View style={[styles.footer, { paddingBottom: insets.bottom + 10 }]}>
          <PillButton
            title="Use this folder"
            onPress={use}
            disabled={unusable}
            accessibilityHint={unusable ? 'This folder couldn’t be opened. Go back or retry.' : `Claude works in ${path}`}
            testID="use-folder"
          />
        </View>
      )}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  path: { ...type.mono, fontSize: 13, color: colors.text2, paddingHorizontal: layout.side, paddingBottom: 8 },
  listContent: { paddingBottom: 12 },
  more: { marginVertical: 16, alignSelf: 'center' },
  footer: { paddingHorizontal: layout.side, paddingTop: 10, backgroundColor: colors.canvas },
});
