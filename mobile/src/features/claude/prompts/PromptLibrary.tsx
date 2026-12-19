/**
 * The saved-prompts list with search — shared by the manage screen (Claude tab) and the New Session picker.
 *   manage: tap = edit · swipe = Delete · long press = Delete (with confirm)
 *   pick:   tap = use the prompt · swipe = Edit / Delete · long press = Edit
 *   VoiceOver: the same Edit / Delete as rotor actions (Delete asks first there).
 */
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, View } from 'react-native';
import { EmptyState, ErrorState, errorMessage, PillButton, SkeletonRows, toast } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { colors } from '@/shared/tokens';
import { confirmAsync } from '../confirm';
import type { Prompt } from '../types';
import { PromptRow, type PromptRowAction } from './PromptRow';
import { SearchField } from './SearchField';
import { useDebounced, useDeletePrompt, usePromptEvents, usePromptList } from './usePrompts';

export type PromptLibraryMode = 'manage' | 'pick';

export interface PromptLibraryProps {
  mode: PromptLibraryMode;
  /** Open the editor: a prompt to edit, or undefined for a new one. */
  onEdit: (prompt?: Prompt) => void;
  /** Picker mode: the owner chose this prompt. */
  onPick?: (prompt: Prompt) => void;
  /** Space under the last row (tab bar clearance / home indicator). */
  bottomPadding: number;
  testID?: string;
}

export function PromptLibrary({ mode, onEdit, onPick, bottomPadding, testID = 'prompt-library' }: PromptLibraryProps) {
  const { pcName } = useConnection();
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  const list = usePromptList(q);
  usePromptEvents();

  // mutateAsync, not mutate(id, { onSuccess, onError }): rows can be deleted back to back through this one
  // mutation, and TanStack runs per-call mutate callbacks only for the latest call — an earlier row's toast
  // (or its failure) would be lost.
  const { mutateAsync: removeAsync } = useDeletePrompt();
  const del = useCallback(
    (p: Prompt) => {
      removeAsync(p.id).then(
        () => toast.success('Prompt deleted'),
        (err: unknown) => toast.error('Couldn’t delete the prompt', errorMessage(err, pcName)),
      );
    },
    [removeAsync, pcName],
  );

  const confirmDelete = useCallback(
    async (p: Prompt) => {
      const ok = await confirmAsync({ title: `Delete “${p.title}”?`, message: 'This prompt is removed from your PC.', confirmLabel: 'Delete', destructive: true });
      if (ok) del(p);
    },
    [del],
  );

  const actions = useMemo<PromptRowAction[]>(() => {
    const deleteAction: PromptRowAction = { key: 'delete', label: 'Delete', icon: 'trash', tone: 'destructive', onPress: del, onAccessibilityPress: confirmDelete };
    if (mode === 'pick') return [{ key: 'edit', label: 'Edit', icon: 'pencil', tone: 'neutral', onPress: (p) => onEdit(p) }, deleteAction];
    return [deleteAction];
  }, [mode, del, confirmDelete, onEdit]);

  const { items } = list;
  const renderItem = useCallback(
    ({ item, index }: { item: Prompt; index: number }) => (
      <PromptRow
        prompt={item}
        actions={actions}
        separator={index < items.length - 1}
        hint={mode === 'pick' ? 'Uses this prompt for the new session' : 'Edits the prompt'}
        onPress={mode === 'pick' && onPick ? onPick : (p) => onEdit(p)}
        onLongPress={mode === 'pick' ? (p) => onEdit(p) : confirmDelete}
      />
    ),
    [actions, items.length, mode, onPick, onEdit, confirmDelete],
  );

  let empty: ReactElement;
  if (list.isPending) empty = <SkeletonRows count={5} />;
  else if (list.isError && items.length === 0)
    empty = <ErrorState error={list.error} pcName={pcName} title="Couldn’t load prompts" onRetry={() => list.refetch()} retrying={list.isRefetching} />;
  else if (q)
    empty = <EmptyState icon="magnifyingglass" title="No results" message={`No saved prompt matches “${q}”.`} />;
  else
    empty = (
      <EmptyState
        icon="bookmark"
        title="No saved prompts"
        message="Save the prompts you use often and start a session with one tap."
        actionLabel="New Prompt"
        onAction={() => onEdit()}
      />
    );

  const { hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError } = list;
  const footer = isFetchingNextPage ? (
    <ActivityIndicator style={styles.footer} color={colors.text3} accessibilityLabel="Loading more prompts" />
  ) : isFetchNextPageError ? (
    <PillButton title="Couldn’t load more · Try again" variant="tertiary" onPress={() => fetchNextPage()} style={styles.footer} />
  ) : undefined;

  return (
    <View style={styles.flex} testID={testID}>
      <SearchField value={search} onChangeText={setSearch} placeholder="Search" testID="prompt-search" />
      <FlatList
        style={styles.flex}
        data={items}
        keyExtractor={(p) => p.id}
        renderItem={renderItem}
        contentContainerStyle={{ paddingBottom: bottomPadding, paddingTop: 2 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onEndReached={() => {
          if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) fetchNextPage();
        }}
        onEndReachedThreshold={0.6}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  footer: { marginVertical: 18, alignSelf: 'center' },
});
