/**
 * A file on the PC (opened by tapping it in a folder): preview on top (the picture / an inline video player / the
 * icon tile), the cobalt "Open" action (download to this iPhone → Quick Look), share in the top bar, then the facts.
 */
import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { CircleButton, ErrorState, PillButton, Screen, SkeletonRows, TopBar } from '@/core/ui';
import { ApiError } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { layout } from '@/shared/tokens';
import { FileActions } from './components/FileActions';
import { FileDetails } from './components/FileDetails';
import { FilePreview } from './components/FilePreview';
import { InlineNotice } from './components/InlineNotice';
import { useCapsuleClearance } from './components/UploadCapsule';
import { useFileOpen } from './download/useFileOpen';
import { useStat } from './hooks';
import { openFolder } from './navigation';
import { baseName, fitFileName, shortPath } from './paths';

export function FileScreen({ path }: { path: string }) {
  const stat = useStat(path);
  const { pcName } = useConnection();
  const entry = stat.data;
  const isFile = entry?.type === 'file';
  const file = useFileOpen(isFile ? entry : null);
  const name = entry?.name ?? baseName(path);
  const [pulling, setPulling] = useState(false);
  const capsule = useCapsuleClearance();

  const onRefresh = async () => {
    setPulling(true);
    try {
      await stat.refetch();
    } finally {
      setPulling(false);
    }
  };

  const back = <CircleButton icon="chevron.left" label="Back" onPress={() => router.back()} testID="file-back" />;
  const share = isFile ? (
    <CircleButton icon="square.and.arrow.up" label={`Share ${name}`} onPress={file.share} disabled={!!file.downloading} testID="file-share" />
  ) : null;

  let body;
  if (stat.isPending) body = <SkeletonRows count={4} />;
  else if (stat.isError && !entry) body = <FileError error={stat.error} pcName={pcName} onRetry={() => void stat.refetch()} retrying={stat.isRefetching} />;
  else if (entry) {
    body = (
      <View>
        {stat.isRefetchError ? (
          <InlineNotice
            title="Couldn’t refresh"
            error={stat.error}
            pcName={pcName}
            onRetry={() => void stat.refetch()}
            retrying={stat.isRefetching}
            testID="file-refresh-error"
          />
        ) : null}
        <FilePreview entry={entry} pcName={pcName} onOpen={file.open} />
        {isFile ? (
          <FileActions name={entry.name} size={entry.size} pcName={pcName} state={file} />
        ) : (
          <View style={styles.folderAction}>
            <PillButton title="Open folder" onPress={() => openFolder(entry.path)} testID="file-open-folder" />
          </View>
        )}
        <FileDetails entry={entry} />
      </View>
    );
  }

  const parent = entry?.parent ?? null;
  return (
    <Screen
      testID="file-screen"
      topBar={<TopBar left={back} right={share} />}
      title={fitFileName(name)}
      subtitle={parent ? shortPath(parent) : null}
      subtitleMono
      onRefresh={() => void onRefresh()}
      refreshing={pulling}
      contentStyle={capsule ? { paddingBottom: layout.tabBarClearance + capsule } : undefined}
    >
      {body}
    </Screen>
  );
}

/** The file couldn't be looked up: say why in words (like a folder that can't be opened), retry only where it can help. */
function FileError({ error, onRetry, retrying, pcName }: { error: unknown; onRetry: () => void; retrying: boolean; pcName: string | null }) {
  if (error instanceof ApiError && error.code === 'access_denied') {
    return <ErrorState error={error} title="No access" message="Windows doesn’t allow reading this file." testID="file-error" />;
  }
  if (error instanceof ApiError && error.code === 'not_found') {
    return <ErrorState error={error} title="File not found" message="It may have been moved or deleted on the PC." onRetry={onRetry} retrying={retrying} testID="file-error" />;
  }
  return <ErrorState error={error} pcName={pcName} onRetry={onRetry} retrying={retrying} testID="file-error" />;
}

const styles = StyleSheet.create({
  folderAction: { paddingHorizontal: layout.side, paddingBottom: 12 },
});
