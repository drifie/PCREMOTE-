/**
 * Claude tab root — "Sessions" (design v2-01, left phone): Live Tether + glass gear / + (blueprint: gear plus the
 * screen's own action), Large Title, All / Active / Needs you pills with a quiet "Prompts" link at the end of that
 * row (the way into Saved Prompts here; New Session has its own picker), plain list with status dots.
 * Pull to refresh, infinite scroll, live updates.
 */
import { router } from 'expo-router';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSetTetherDetail } from '@/core/connection';
import { CHROME_MAX_SCALE, CircleButton, EmptyState, ErrorState, FilterPills, Icon, PillButton, ScreenList, SettingsButton, SkeletonRows, TopBar, type FilterOption } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { colors, layout } from '@/shared/tokens';
import type { SessionSummary } from '../types';
import { useNow } from '../useNow';
import { applyFilter, needsYou, runningCount, type SessionFilter } from './model';
import { SessionRow } from './SessionRow';
import { useSessions } from './useSessions';

const EMPTY: Record<SessionFilter, { icon: 'bubble.left' | 'bolt' | 'checkmark.circle.fill'; title: string; message: string }> = {
  all: { icon: 'bubble.left', title: 'No sessions yet', message: 'Start Claude in one of your project folders and it shows up here.' },
  active: { icon: 'bolt', title: 'Nothing running', message: 'Sessions that are working right now show up here.' },
  needs: { icon: 'checkmark.circle.fill', title: 'All clear', message: 'Nothing is waiting for you.' },
};

export function openSession(id: string) {
  router.push({ pathname: '/session/[id]', params: { id } });
}

export function SessionsScreen() {
  const { sessions, list, perms, refresh, refreshing } = useSessions();
  const { pcName } = useConnection();
  const [filter, setFilter] = useState<SessionFilter>('all');
  const now = useNow();

  const running = runningCount(list);
  useSetTetherDetail(running > 0 ? `${running} running` : null);

  const needsCount = useMemo(() => list.filter((s) => needsYou(s, perms)).length, [list, perms]);
  const rows = useMemo(() => applyFilter(list, filter, perms), [list, filter, perms]);
  const options: FilterOption<SessionFilter>[] = [
    { key: 'all', label: 'All' },
    { key: 'active', label: 'Active' },
    { key: 'needs', label: 'Needs you', count: needsCount, countTone: 'amber' },
  ];

  const { hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError } = sessions;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const renderItem = useCallback(
    ({ item, index }: { item: SessionSummary; index: number }) => (
      <SessionRow session={item} permission={perms.get(item.id)} now={now} onOpen={openSession} separator={index < rows.length - 1} />
    ),
    [perms, now, rows.length],
  );

  let empty: ReactElement;
  if (sessions.isPending) empty = <SkeletonRows count={6} />;
  else if (sessions.isError && list.length === 0)
    empty = <ErrorState error={sessions.error} pcName={pcName} title="Couldn’t load sessions" onRetry={() => sessions.refetch()} retrying={sessions.isRefetching} />;
  else {
    const e = EMPTY[filter];
    empty = (
      <EmptyState
        icon={e.icon}
        title={e.title}
        message={e.message}
        actionLabel={filter === 'all' ? 'New Session' : undefined}
        onAction={filter === 'all' ? () => router.push('/new') : undefined}
      />
    );
  }

  const footer = isFetchingNextPage ? (
    <ActivityIndicator style={styles.footer} color={colors.text3} accessibilityLabel="Loading more sessions" testID="sessions-more" />
  ) : isFetchNextPageError ? (
    <PillButton title="Couldn’t load more · Try again" variant="tertiary" onPress={() => fetchNextPage()} style={styles.footer} testID="sessions-more-retry" />
  ) : undefined;

  return (
    <ScreenList
      testID="sessions-screen"
      title="Sessions"
      topBar={
        <TopBar
          right={
            <>
              <SettingsButton />
              <CircleButton icon="plus" label="New session" onPress={() => router.push('/new')} testID="new-session-button" />
            </>
          }
        />
      }
      header={
        <View style={styles.filters}>
          <FilterPills options={options} value={filter} onChange={setFilter} style={styles.pills} testID="session-filters" />
          <Pressable
            onPress={() => router.push('/claude/prompts')}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Saved prompts"
            testID="prompts-link"
            style={({ pressed }) => [styles.promptsLink, pressed && styles.pressed]}
          >
            <Icon name="bookmark" size={15} color={colors.text2} weight="medium" />
            <Text style={styles.promptsLabel} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              Prompts
            </Text>
          </Pressable>
        </View>
      }
      data={rows}
      keyExtractor={(s: SessionSummary) => s.id}
      renderItem={renderItem}
      extraData={perms}
      refreshing={refreshing}
      onRefresh={refresh}
      onEndReached={loadMore}
      onEndReachedThreshold={0.6}
      ListEmptyComponent={empty}
      ListFooterComponent={footer}
    />
  );
}

const styles = StyleSheet.create({
  filters: { paddingBottom: 10, flexDirection: 'row', alignItems: 'center' },
  pills: { flexGrow: 1, flexShrink: 1 },
  promptsLink: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 34, paddingLeft: 8, paddingRight: layout.side },
  // Quiet (text2): the screen's one accent is the + New session action; this is a secondary way in.
  promptsLabel: { fontSize: 15, fontWeight: '500', color: colors.text2, letterSpacing: -0.2 },
  pressed: { opacity: 0.5 },
  footer: { marginVertical: 18, alignSelf: 'center' },
});
