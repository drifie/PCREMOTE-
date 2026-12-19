/** Contents of the folder screen's two menus: the title's parent-folder menu and the "…" menu. */
import type { IconName } from '@/core/ui';
import type { MenuSection } from './components/PopoverMenu';
import { ancestorsOf, baseName, isDriveRoot } from './paths';
import type { ListPrefs, SortKey } from './types';

const SORTS: { key: SortKey; title: string; asc: string; desc: string }[] = [
  { key: 'name', title: 'Name', asc: 'A to Z', desc: 'Z to A' },
  { key: 'date', title: 'Date', asc: 'Oldest first', desc: 'Newest first' },
  { key: 'size', title: 'Size', asc: 'Smallest first', desc: 'Largest first' },
];

export interface MoreMenuActions {
  onSort: (key: SortKey) => void;
  onToggleHidden: () => void;
  onCopyPath: () => void;
  /** Upload into this folder (Files · Upload). Omitted → no upload items. */
  onUploadPhotos?: () => void;
  onUploadFiles?: () => void;
  /** An upload is running: the upload items are greyed out. */
  uploading?: boolean;
}

export function moreMenuSections(prefs: ListPrefs, actions: MoreMenuActions): MenuSection[] {
  const upload: MenuSection[] =
    actions.onUploadPhotos && actions.onUploadFiles
      ? [
          {
            key: 'upload',
            items: [
              {
                key: 'upload-photos',
                title: 'Upload photos',
                subtitle: actions.uploading ? 'An upload is running' : undefined,
                icon: 'photo.on.rectangle',
                disabled: actions.uploading,
                onPress: actions.onUploadPhotos,
              },
              {
                key: 'upload-files',
                title: 'Upload files',
                subtitle: actions.uploading ? 'An upload is running' : undefined,
                icon: 'doc',
                disabled: actions.uploading,
                onPress: actions.onUploadFiles,
              },
            ],
          },
        ]
      : [];
  return [
    ...upload,
    {
      key: 'sort',
      title: 'Sort by',
      items: SORTS.map((s) => ({
        key: `sort-${s.key}`,
        title: s.title,
        subtitle: prefs.sort === s.key ? (prefs.order === 'asc' ? s.asc : s.desc) : undefined,
        checked: prefs.sort === s.key,
        icon: (prefs.sort === s.key ? (prefs.order === 'asc' ? 'chevron.up' : 'chevron.down') : undefined) as IconName | undefined,
        onPress: () => actions.onSort(s.key),
      })),
    },
    {
      key: 'view',
      items: [{ key: 'hidden', title: 'Show hidden files', checked: prefs.showHidden, onPress: actions.onToggleHidden }],
    },
    {
      key: 'path',
      items: [{ key: 'copy-path', title: 'Copy path', icon: 'doc.on.doc', onPress: actions.onCopyPath }],
    },
  ];
}

/** The folders above `path` (nearest first) and "This PC" at the end. `go(null)` = This PC. */
export function titleMenuSections(path: string, pcName: string | null, go: (target: string | null) => void): MenuSection[] {
  const items = ancestorsOf(path).map((p) => ({
    key: `up-${p}`,
    title: baseName(p),
    icon: (isDriveRoot(p) ? 'internaldrive' : 'folder') as IconName,
    onPress: () => go(p),
  }));
  items.push({ key: 'up-root', title: 'This PC', subtitle: pcName ?? undefined, icon: 'desktopcomputer', onPress: () => go(null) } as (typeof items)[number]);
  return [{ key: 'parents', items }];
}
