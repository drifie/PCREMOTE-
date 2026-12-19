/** One folder / file row (design: icon tile or thumbnail, name, "24 items" or "2.4 MB · Yesterday", chevron on folders). */
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Icon, ListRow } from '@/core/ui';
import { useApi } from '@/shared/api';
import { colors, radius } from '@/shared/tokens';
import { useFolderCount } from '../hooks';
import { hasThumbnail, iconFor } from '../kinds';
import { fileSubtitle, itemCount } from '../labels';
import { fileSource } from '../source';
import type { FileEntry } from '../types';

export interface EntryRowProps {
  entry: FileEntry;
  showHidden: boolean;
  onPress: (entry: FileEntry) => void;
  separator?: boolean;
  /**
   * Folders: ask the PC for "N items" now (row on screen, screen focused). Each count is a folder scan on the PC.
   * `null` = this folder never gets a count (beyond the first folders of a big listing) — it just says "Folder".
   */
  count?: boolean | null;
  /** Files: load the image thumbnail (the row has been on screen). Thumbnails load the whole file. */
  thumbnail?: boolean;
}

/**
 * Hidden entries (desktop.ini, $RECYCLE.BIN …) have a dimmed icon tile, like Explorer — the text keeps full contrast
 * and says "Hidden".
 */
function HiddenTile({ entry }: { entry: FileEntry }) {
  return (
    <View style={styles.hiddenTile}>
      <Icon name={iconFor(entry)} size={19} color={colors.text} />
    </View>
  );
}

function withHidden(entry: FileEntry, subtitle: string): string {
  if (!entry.hidden) return subtitle;
  return subtitle.trim() ? `${subtitle} · Hidden` : 'Hidden';
}

function FolderRow({ entry, showHidden, onPress, separator, count: countMode = true }: EntryRowProps) {
  const count = useFolderCount(entry.path, showHidden, countMode === true);
  // A blank line while counting keeps the row height steady; "Folder" when the PC won't say (no access) or isn't asked.
  const base = count.data !== undefined ? itemCount(count.data) : count.isError || countMode === null ? 'Folder' : ' ';
  return (
    <ListRow
      icon={iconFor(entry)}
      leading={entry.hidden ? <HiddenTile entry={entry} /> : undefined}
      title={entry.name}
      subtitle={withHidden(entry, base)}
      chevron
      separator={separator}
      onPress={() => onPress(entry)}
      accessibilityLabel={`${entry.name}, folder${count.data !== undefined ? `, ${itemCount(count.data)}` : ''}${entry.hidden ? ', hidden' : ''}`}
      accessibilityHint="Opens the folder"
      testID={`entry-${entry.name}`}
    />
  );
}

function FileRow({ entry, onPress, separator, thumbnail = true }: EntryRowProps) {
  const api = useApi();
  const subtitle = fileSubtitle(entry);
  const thumb = thumbnail && !entry.hidden && hasThumbnail(entry) ? fileSource(api, entry) : null;
  return (
    <ListRow
      icon={iconFor(entry)}
      thumb={thumb}
      leading={entry.hidden ? <HiddenTile entry={entry} /> : undefined}
      title={entry.name}
      subtitle={withHidden(entry, subtitle)}
      separator={separator}
      onPress={() => onPress(entry)}
      accessibilityLabel={`${entry.name}, ${subtitle}${entry.hidden ? ', hidden' : ''}`}
      testID={`entry-${entry.name}`}
    />
  );
}

export const EntryRow = memo(function EntryRow(props: EntryRowProps) {
  return props.entry.type === 'dir' ? <FolderRow {...props} /> : <FileRow {...props} />;
});

const styles = StyleSheet.create({
  // Same tile as ListRow's icon tile (36pt, tile radius, fill), dimmed.
  hiddenTile: { width: 36, height: 36, borderRadius: radius.tile, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center', opacity: 0.5 },
});
