/** The file's facts under the preview: Name, Kind, Size, Modified, Created, Where (plain rows with hairlines). */
import { StyleSheet, Text, View } from 'react-native';
import { formatBytes } from '@/core/ui';
import { colors, layout, type } from '@/shared/tokens';
import { kindOf, type FileKind } from '../kinds';
import type { StatResult } from '../types';

const KIND_NAMES: Record<FileKind, string> = {
  folder: 'Folder',
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  pdf: 'PDF document',
  text: 'Text document',
  code: 'Source code',
  script: 'Program or script',
  archive: 'Archive',
  document: 'Document',
  other: 'File',
};

export function kindLabel(kind: FileKind, ext: string | null): string {
  if (!ext) return KIND_NAMES[kind];
  if (kind === 'other') return `${ext} file`;
  return KIND_NAMES[kind].toUpperCase().includes(ext) ? KIND_NAMES[kind] : `${KIND_NAMES[kind]} (${ext})`;
}

export function fullDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function FileDetails({ entry }: { entry: StatResult }) {
  const ext = entry.ext ? entry.ext.toUpperCase() : null;
  // [label, value, mono, lines] — the full name and the folder wrap; the large title may be shortened.
  const rows: [string, string, boolean, number][] = [
    ['Name', entry.name, false, 4],
    ['Kind', kindLabel(kindOf(entry), ext), false, 1],
    ['Size', entry.size !== null ? formatBytes(entry.size) : '—', false, 1],
    ['Modified', fullDate(entry.modifiedAt), false, 1],
    ['Created', fullDate(entry.createdAt), false, 1],
    ['Where', entry.parent ?? entry.path, true, 3],
  ];
  return (
    <View>
      {rows.map(([label, value, mono, lines], i) => (
        <View key={label} style={[styles.row, i === rows.length - 1 && styles.last]} accessible accessibilityLabel={`${label}: ${value}`}>
          <Text style={styles.label}>{label}</Text>
          <Text style={[styles.value, mono && styles.mono]} numberOfLines={lines} selectable>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 16,
    minHeight: layout.groupRowHeight,
    paddingVertical: 15,
    // Hairline stops at the 20pt content margin, like every plain list (Sessions, Files rows, Saved Prompts).
    marginHorizontal: layout.side,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  last: { borderBottomWidth: 0 },
  label: { ...type.body, color: colors.text2, width: 92 },
  value: { ...type.body, color: colors.text, flex: 1, textAlign: 'right' },
  mono: { ...type.mono, lineHeight: 20, color: colors.text },
});
