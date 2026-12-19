/**
 * Media · Gallery — design: Media in design/out/v2-03-files-media.jpg.
 * Edge-to-edge 3-column grid under a translucent header (Large Title "Media", All / Photos / Videos), glass day
 * labels, frosted duration badges, infinite scroll, folder filter sheet, live indexing capsule. Tap → /media/<id>.
 * Optional route param `folder` (Windows path) opens the gallery limited to that folder.
 */
import { useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Animated, PixelRatio, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { EmptyState, ErrorState, PillButton, errorMessage, toast, useInsets } from '@/core/ui';
import { ApiError, useApi } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { colors, layout } from '@/shared/tokens';
import { FolderSheet } from './components/FolderSheet';
import { IndexingCapsule } from './components/IndexingCapsule';
import { GridFooterSpinner, MediaGrid } from './components/MediaGrid';
import { MediaHeader } from './components/MediaHeader';
import { SkeletonGrid } from './components/SkeletonGrid';
import { baseName, buildRows, thumbSizeFor, tileSize } from './grid';
import { useMediaIndexEvents, useMediaItems, useMediaStatus } from './hooks';
import { mediaKeys } from './keys';
import type { MediaFilter, MediaFolder, MediaItem } from './types';

/** iOS: the grid uses contentInset, so its scroll offset starts at -headerHeight. */
const INSET_PLATFORM = Platform.OS === 'ios';
/** Top-bar (52) + large title block (~65) + segmented pill (40) + bottom padding (10), before measuring. */
const HEADER_ESTIMATE = 167;
/** Extra bottom room while the indexing capsule floats above the tab bar. */
const CAPSULE_ROOM = 72;

interface FolderFilter {
  path: string;
  name: string;
}

export function GalleryScreen() {
  const api = useApi();
  const qc = useQueryClient();
  const insets = useInsets();
  const { pcName } = useConnection();
  const params = useLocalSearchParams<{ folder?: string }>();
  const window = useWindowDimensions();

  const [filter, setFilter] = useState<MediaFilter>('all');
  const [folder, setFolder] = useState<FolderFilter | null>(() => (params.folder ? { path: params.folder, name: baseName(params.folder) } : null));
  const [sheetOpen, setSheetOpen] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [width, setWidth] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(insets.top + HEADER_ESTIMATE);
  const [scrollY] = useState(() => new Animated.Value(0));

  // A deep link / another screen can open the gallery on a folder (adjusted while rendering when the param changes).
  const [paramFolder, setParamFolder] = useState(params.folder);
  if (params.folder !== paramFolder) {
    setParamFolder(params.folder);
    if (params.folder) setFolder({ path: params.folder, name: baseName(params.folder) });
  }

  const items = useMediaItems(filter, folder?.path ?? null);
  const status = useMediaStatus();
  const indexing = !!status.data?.refreshing;
  const progress = useMediaIndexEvents(indexing);

  const tile = tileSize(width || window.width);
  const thumbSize = thumbSizeFor(tile, PixelRatio.get());
  const rows = useMemo(() => buildRows(items.items), [items.items]);

  const edgeOpacity = useMemo(
    () => {
      const range = { inputRange: [0, 8], outputRange: [0, 1], extrapolate: 'clamp' as const };
      return INSET_PLATFORM ? Animated.add(scrollY, headerHeight).interpolate(range) : scrollY.interpolate(range);
    },
    [scrollY, headerHeight],
  );

  const open = useCallback(
    (item: MediaItem) => {
      qc.setQueryData(mediaKeys.item(item.id), item);
      const extra: Record<string, string> = {};
      if (filter !== 'all') extra.type = filter;
      if (folder) extra.folder = folder.path;
      router.push({ pathname: '/media/[id]', params: { id: item.id, ...extra } });
    },
    [qc, filter, folder],
  );

  const onRefresh = async () => {
    setPulling(true);
    try {
      // One items request however deep the user scrolled (see refreshTop). With rows on screen nothing else would
      // show a failure; with none, the error state does.
      const [r] = await Promise.allSettled([items.refreshTop(), status.refetch()]);
      if (r.status === 'rejected' && rows.length > 0) toast.error('Couldn’t refresh', errorMessage(r.reason, pcName));
    } finally {
      setPulling(false);
    }
  };

  const onEndReached = () => {
    if (items.hasNextPage && !items.isFetchingNextPage && !items.isFetchNextPageError) void items.fetchNextPage();
  };

  const selectFolder = (f: MediaFolder | null) => {
    setFolder(f ? { path: f.path, name: f.name } : null);
    setSheetOpen(false);
  };

  const footer = items.isFetchingNextPage ? (
    <GridFooterSpinner />
  ) : items.isFetchNextPageError ? (
    <View style={styles.more}>
      <PillButton title="Couldn’t load more · Try again" variant="tertiary" block={false} onPress={() => void items.fetchNextPage()} testID="media-load-more-retry" />
    </View>
  ) : null;

  const empty = (() => {
    if (items.isPending) return <SkeletonGrid tile={tile} />;
    if (items.isError) {
      // 404: the folder is no longer a media root; 400 invalid_path: a malformed folder (bad deep link / route param).
      const err = items.error;
      const gone = folder && err instanceof ApiError && (err.status === 404 || (err.status === 400 && err.code === 'invalid_path'));
      if (gone) {
        return (
          <EmptyState icon="folder" title="Folder not in the gallery" message={`${folder.name} isn’t one of the media folders on ${pcName ?? 'your PC'} anymore.`} actionLabel="Show all photos & videos" onAction={() => setFolder(null)} />
        );
      }
      return <ErrorState error={items.error} pcName={pcName} title="Couldn’t load your media" onRetry={() => void items.refetch()} retrying={items.isRefetching} />;
    }
    return <GalleryEmpty filter={filter} folderName={folder?.name ?? null} indexing={indexing} pcName={pcName} onShowAll={() => setFolder(null)} />;
  })();

  return (
    <View style={styles.screen} testID="media-gallery">
      <MediaGrid
        api={api}
        rows={rows}
        tile={tile}
        thumbSize={thumbSize}
        onPress={open}
        topInset={headerHeight}
        bottomInset={layout.tabBarClearance + (indexing ? CAPSULE_ROOM : 0)}
        scrollY={scrollY}
        refreshing={pulling}
        onRefresh={onRefresh}
        onEndReached={onEndReached}
        footer={footer}
        empty={empty}
        onWidth={setWidth}
      />
      <MediaHeader
        filter={filter}
        onFilter={setFilter}
        folderName={folder?.name ?? null}
        onOpenFolders={() => setSheetOpen(true)}
        onClearFolder={() => setFolder(null)}
        edgeOpacity={edgeOpacity}
        onLayout={(e) => setHeaderHeight(Math.round(e.nativeEvent.layout.height))}
      />
      {indexing ? <IndexingCapsule progress={progress} pcName={pcName} /> : null}
      <FolderSheet visible={sheetOpen} selected={folder?.path ?? null} status={status.data} onSelect={selectFolder} onClose={() => setSheetOpen(false)} />
    </View>
  );
}


function GalleryEmpty({ filter, folderName, indexing, pcName, onShowAll }: { filter: MediaFilter; folderName: string | null; indexing: boolean; pcName: string | null; onShowAll: () => void }) {
  const pc = pcName ?? 'your PC';
  if (indexing && filter === 'all' && !folderName) {
    return <EmptyState icon="photo.on.rectangle" title="Indexing your library" message={`Photos and videos from ${pc} appear here as they’re found.`} testID="media-empty" />;
  }
  const what = filter === 'photo' ? 'photos' : filter === 'video' ? 'videos' : 'photos or videos';
  if (folderName) {
    return <EmptyState icon="folder" title={`No ${what} in ${folderName}`} actionLabel="Show all folders" onAction={onShowAll} testID="media-empty" />;
  }
  return (
    <EmptyState
      icon={filter === 'video' ? 'film' : 'photo.on.rectangle'}
      title={`No ${what} yet`}
      message={`PC Remote shows what’s in the Pictures and Videos folders on ${pc}.`}
      testID="media-empty"
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  more: { alignItems: 'center', paddingVertical: 16 },
});
