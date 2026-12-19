/** "This PC": the PC's folders (Desktop, Documents, Downloads, Pictures, Videos) and drives with free space. */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { EmptyState, ErrorState, ListRow, Screen, SettingsButton, SkeletonRows, TopBar } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { InlineNotice } from './components/InlineNotice';
import { SectionCaption } from './components/SectionCaption';
import { useRefreshOnFocus, useRoots } from './hooks';
import { filesKeys, ROOTS_STALE_MS } from './keys';
import { shortcutIcon } from './kinds';
import { driveSubtitle } from './labels';
import { openFolder } from './navigation';

export function RootsScreen() {
  const roots = useRoots();
  const { pcName } = useConnection();
  const [pulling, setPulling] = useState(false);
  useRefreshOnFocus(filesKeys.roots, ROOTS_STALE_MS);

  const onRefresh = async () => {
    setPulling(true);
    try {
      await roots.refetch();
    } finally {
      setPulling(false);
    }
  };

  const shortcuts = roots.data?.shortcuts ?? [];
  const drives = roots.data?.drives ?? [];

  let body;
  if (roots.isPending) body = <SkeletonRows leading count={7} style={styles.skeleton} />;
  else if (roots.isError && !roots.data) body = <ErrorState error={roots.error} pcName={pcName} onRetry={() => void roots.refetch()} retrying={roots.isRefetching} testID="files-error" />;
  else if (!shortcuts.length && !drives.length)
    body = <EmptyState icon="internaldrive" title="Nothing to show" message={`${pcName ?? 'The PC'} didn’t report any drives or folders.`} onAction={() => void roots.refetch()} actionLabel="Refresh" />;
  else
    body = (
      <>
        {roots.isRefetchError ? (
          <InlineNotice
            title="Couldn’t refresh"
            error={roots.error}
            pcName={pcName}
            onRetry={() => void roots.refetch()}
            retrying={roots.isRefetching}
            testID="files-refresh-error"
          />
        ) : null}
        {shortcuts.length ? (
          <View>
            <SectionCaption title="Folders" />
            {shortcuts.map((f, i) => (
              <ListRow
                key={f.id}
                icon={shortcutIcon(f.id)}
                title={f.name}
                chevron
                separator={i < shortcuts.length - 1}
                onPress={() => openFolder(f.path)}
                accessibilityLabel={`${f.name}, folder`}
                accessibilityHint="Opens the folder"
                testID={`root-${f.id}`}
              />
            ))}
          </View>
        ) : null}
        {drives.length ? (
          <View>
            <SectionCaption title="Drives" />
            {drives.map((d, i) => (
              <ListRow
                key={d.path}
                icon="internaldrive"
                title={d.name}
                subtitle={driveSubtitle(d)}
                chevron
                separator={i < drives.length - 1}
                onPress={() => openFolder(d.path)}
                accessibilityLabel={`Drive ${d.name.replace(/:$/, '')}, ${driveSubtitle(d)}`}
                accessibilityHint="Opens the drive"
                testID={`root-drive-${d.name.replace(/:$/, '')}`}
              />
            ))}
          </View>
        ) : null}
      </>
    );

  return (
    <Screen testID="files-roots" topBar={<TopBar right={<SettingsButton />} />} title="This PC" subtitle={pcName} refreshing={pulling} onRefresh={onRefresh}>
      {body}
    </Screen>
  );
}

const styles = StyleSheet.create({ skeleton: { marginTop: 8 } });
