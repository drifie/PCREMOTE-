/**
 * A folder on the PC (design: Files in v2-03-files-media.jpg): Large Title = folder name with a chevron menu of the
 * folders above it, mono path caption, plain rows with icon tiles / thumbnails, "…" menu (sort, hidden files,
 * copy path, upload photos / files), search, pull-to-refresh, paging, live refresh on uploads.
 */
import * as Clipboard from 'expo-clipboard';
import { useIsFocused, useNavigation } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View, type ListViewToken } from 'react-native';
import { CircleButton, EmptyState, ErrorState, ScreenList, SettingsButton, SkeletonRows, toast, TopBar } from '@/core/ui';
import { ApiError } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { colors, layout, type } from '@/shared/tokens';
import { EntryRow } from './components/EntryRow';
import { InlineNotice } from './components/InlineNotice';
import { useCapsuleClearance } from './components/UploadCapsule';
import { PopoverMenu, useMenuAnchor } from './components/PopoverMenu';
import { SearchField } from './components/SearchField';
import { useFolder, useRefreshOnFocus } from './hooks';
import { filesKeys, FIRST_SCREEN_ROWS, LIST_STALE_MS, SEARCH_MAX_ROWS } from './keys';
import { moreMenuSections, titleMenuSections } from './menus';
import { goToFolder, openFile, openFolder, type StackStateLike } from './navigation';
import { baseName, fitTitle, shortPath } from './paths';
import { chooseSort, toggleHidden, useListPrefs } from './prefs';
import { countMode, thumbnailAllowed, type RowView } from './rowLoads';
import type { FileEntry } from './types';
import { useUpload } from './upload/store';
import { useUploadActions } from './upload/useUploadActions';

/** The title menu opens under the mono path caption, not over it. */
const TITLE_CAPTION = 18;
/** A row counts as on screen once a third of it has been visible for a moment (a fast fling doesn't count). */
const VIEWABILITY = { itemVisiblePercentThreshold: 30, minimumViewTime: 250 };

export function FolderScreen({ path }: { path: string }) {
  const prefs = useListPrefs();
  const focused = useIsFocused();
  // Folders under the open one in the stack don't fetch (a new sort would otherwise rescan every one of them).
  const folder = useFolder(path, prefs, focused);
  const { pcName } = useConnection();
  const navigation = useNavigation();
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState('');
  const [pulling, setPulling] = useState(false);
  const { ref: moreRef, rect: moreRect, open: openMore, close: closeMore } = useMenuAnchor({ x: 1000, y: 60, width: 44, height: 44 });
  const { ref: titleRef, rect: titleRect, open: openTitleMenu, close: closeTitleMenu } = useMenuAnchor({ x: layout.side, y: 110, width: 0, height: 0 });
  useRefreshOnFocus(filesKeys.list(path, prefs), LIST_STALE_MS);
  const uploadState = useUpload();
  const capsuleClearance = useCapsuleClearance();

  // Which rows are on screen now (folder counts) and which have been (thumbnails stay once loaded).
  // Until the list first reports, the first screenful counts as on screen.
  const [onScreen, setOnScreen] = useState<ReadonlySet<string> | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  // Must keep one identity for the list's lifetime (FlatList doesn't support changing it on the fly): a lazy state
  // initializer is created once and never replaced.
  const [onViewableItemsChanged] = useState(() => ({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    const now = new Set(viewableItems.map((v) => (v.item as FileEntry).path));
    setOnScreen(now);
    setSeen((prev) => ([...now].every((p) => prev.has(p)) ? prev : new Set([...prev, ...now])));
  });
  const view = useMemo<RowView>(() => ({ focused, onScreen, seen }), [focused, onScreen, seen]);

  const shownPath = folder.folderPath;
  const title = baseName(shownPath);
  const { uploadPhotos, uploadFiles } = useUploadActions(shownPath);
  const needle = search.trim().toLowerCase();
  const rows = useMemo(() => (needle ? folder.items.filter((e) => e.name.toLowerCase().includes(needle)) : folder.items), [folder.items, needle]);

  // While searching a big folder, keep loading pages so the filter sees all of it (up to SEARCH_MAX_ROWS).
  // A failed page stops it (the footer offers "Try again") — never retried in a loop.
  // While the rows are the previous sort's (placeholder until the new sort arrives) there is no paging: their
  // cursor belongs to the old sort.
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, isPlaceholderData } = folder;
  const canPage = hasNextPage && !isPlaceholderData && !isFetchingNextPage && !isFetchNextPageError;
  const searchLoading = !!needle && hasNextPage && !isFetchNextPageError && folder.items.length < SEARCH_MAX_ROWS;
  useEffect(() => {
    if (searchLoading && canPage) void fetchNextPage();
  }, [searchLoading, canPage, fetchNextPage]);

  const onRefresh = useCallback(async () => {
    setPulling(true);
    try {
      await folder.refetch();
    } finally {
      setPulling(false);
    }
  }, [folder]);

  const retryPage = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  const onEntry = useCallback((entry: FileEntry) => (entry.type === 'dir' ? openFolder(entry.path) : openFile(entry.path)), []);

  const copyPath = async () => {
    try {
      await Clipboard.setStringAsync(shownPath);
      toast.success('Path copied');
    } catch {
      toast.error('Couldn’t copy the path');
    }
  };

  const closeSearch = () => {
    setSearching(false);
    setSearch('');
  };

  const topBar = (
    <TopBar
      right={
        <>
          <SettingsButton />
          <CircleButton icon="magnifyingglass" label="Search this folder" onPress={() => (searching ? closeSearch() : setSearching(true))} testID="files-search-button" />
          <View ref={moreRef} collapsable={false}>
            <CircleButton icon="ellipsis" label="More" onPress={openMore} testID="files-more-button" />
          </View>
        </>
      }
    />
  );

  const listEmpty = () => {
    if (folder.isPending) return <SkeletonRows leading count={7} />;
    if (folder.isError && !folder.data) return <FolderError error={folder.error} retrying={folder.isRefetching} onRetry={() => void folder.refetch()} pcName={pcName} />;
    if (needle && (searchLoading || isFetchingNextPage)) {
      return (
        <View style={styles.searching} accessible accessibilityLabel="Searching">
          <ActivityIndicator color={colors.text3} />
          <Text style={styles.searchingText}>Searching…</Text>
        </View>
      );
    }
    if (needle) return <EmptyState icon="magnifyingglass" title="No results" message={`Nothing in ${title} matches “${search.trim()}”.`} />;
    return (
      <EmptyState
        icon="folder"
        title="This folder is empty"
        message={prefs.showHidden ? undefined : 'Hidden files aren’t shown.'}
        actionLabel={prefs.showHidden ? undefined : 'Show hidden files'}
        onAction={prefs.showHidden ? undefined : toggleHidden}
      />
    );
  };

  return (
    <>
      <ScreenList
        testID="files-folder"
        topBar={topBar}
        title={fitTitle(title)}
        titleAccessory={<View ref={titleRef} collapsable={false} style={styles.titleAnchor} />}
        onTitlePress={openTitleMenu}
        subtitle={shortPath(shownPath)}
        subtitleMono
        header={searching ? <SearchField value={search} onChange={setSearch} onCancel={closeSearch} /> : null}
        listHeader={
          folder.isRefetchError && folder.data ? (
            <InlineNotice
              title="Couldn’t refresh"
              error={folder.error}
              pcName={pcName}
              onRetry={() => void folder.refetch()}
              retrying={folder.isRefetching}
              testID="files-refresh-error"
            />
          ) : null
        }
        data={folder.isError && !folder.data ? [] : rows}
        keyExtractor={(e: FileEntry) => e.path}
        renderItem={({ item, index }: { item: FileEntry; index: number }) => (
          <EntryRow
            entry={item}
            showHidden={prefs.showHidden}
            onPress={onEntry}
            separator={index < rows.length - 1}
            count={countMode(index, item.path, view)}
            thumbnail={thumbnailAllowed(index, item.path, view)}
          />
        )}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY}
        ListEmptyComponent={listEmpty()}
        ListFooterComponent={
          isFetchingNextPage && rows.length ? (
            <ActivityIndicator style={styles.footer} color={colors.text3} accessibilityLabel="Loading more" />
          ) : isFetchNextPageError ? (
            <InlineNotice title="Couldn’t load more" error={folder.error} pcName={pcName} onRetry={retryPage} testID="files-page-error" />
          ) : undefined
        }
        onEndReached={() => {
          if (canPage) void fetchNextPage();
        }}
        onEndReachedThreshold={0.6}
        refreshing={pulling}
        onRefresh={onRefresh}
        contentContainerStyle={capsuleClearance ? { paddingBottom: layout.tabBarClearance + capsuleClearance } : undefined}
        keyboardDismissMode="on-drag"
        initialNumToRender={FIRST_SCREEN_ROWS}
        windowSize={9}
      />
      <PopoverMenu
        anchor={moreRect}
        align="right"
        accessibilityLabel="Folder options"
        testID="files-more-menu"
        onClose={closeMore}
        sections={moreMenuSections(prefs, {
          onSort: chooseSort,
          onToggleHidden: toggleHidden,
          onCopyPath: () => void copyPath(),
          onUploadPhotos: uploadPhotos,
          onUploadFiles: uploadFiles,
          uploading: uploadState?.phase === 'uploading',
        })}
      />
      <PopoverMenu
        anchor={titleRect ? { ...titleRect, x: layout.side, height: titleRect.height + TITLE_CAPTION } : null}
        align="left"
        accessibilityLabel="Folders above this one"
        testID="files-title-menu"
        onClose={closeTitleMenu}
        sections={titleMenuSections(shownPath, pcName, (target) => goToFolder(target, navigation.getState() as StackStateLike | undefined))}
      />
    </>
  );
}

function FolderError({ error, onRetry, retrying, pcName }: { error: unknown; onRetry: () => void; retrying: boolean; pcName: string | null }) {
  if (error instanceof ApiError && error.code === 'access_denied') {
    return <ErrorState error={error} title="No access" message="Windows doesn’t allow opening this folder." testID="files-error" />;
  }
  if (error instanceof ApiError && error.code === 'not_found') {
    return <ErrorState error={error} title="Folder not found" message="It may have been moved or deleted on the PC." onRetry={onRetry} retrying={retrying} testID="files-error" />;
  }
  if (error instanceof ApiError && error.code === 'not_a_directory') {
    return <ErrorState error={error} title="Not a folder" message="This path points to a file." testID="files-error" />;
  }
  return <ErrorState error={error} pcName={pcName} onRetry={onRetry} retrying={retrying} testID="files-error" />;
}

const styles = StyleSheet.create({
  titleAnchor: { width: 1, height: 41, marginLeft: -6 },
  footer: { paddingVertical: 20 },
  searching: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 40 },
  searchingText: { ...type.secondary, color: colors.text2 },
});
