/**
 * Saved Prompts screens (design v2-02, right phone): glass ‹ · "Saved Prompts" · glass +, search, plain list.
 *   PromptsManageScreen — (tabs)/claude/prompts: manage (tap = edit).
 *   PromptsPickerScreen — new/prompts inside the New Session sheet: tap = use the prompt, then back.
 */
import { router } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { CircleButton, SheetHeader, SheetScreen, TopBar, useBottomClearance, useInsets } from '@/core/ui';
import { colors } from '@/shared/tokens';
import type { Prompt } from '../types';
import { pickPrompt } from './picked';
import { PromptLibrary } from './PromptLibrary';

function goBack(fallback: '/claude' | '/new') {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}

export function PromptsManageScreen() {
  const insets = useInsets();
  const bottom = useBottomClearance(true);
  const edit = useCallback((p?: Prompt) => {
    router.push(p ? { pathname: '/claude/prompt', params: { id: p.id } } : '/claude/prompt');
  }, []);
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]} testID="prompts-screen">
      <TopBar
        left={<CircleButton icon="chevron.left" label="Back" onPress={() => goBack('/claude')} testID="prompts-back" />}
        title="Saved Prompts"
        titleAlwaysVisible
        right={<CircleButton icon="plus" label="New prompt" onPress={() => edit()} testID="prompt-add" />}
      />
      <View style={styles.gap} />
      <PromptLibrary mode="manage" onEdit={edit} bottomPadding={bottom} />
    </View>
  );
}

export function PromptsPickerScreen() {
  const insets = useInsets();
  const edit = useCallback((p?: Prompt) => {
    router.push(p ? { pathname: '/new/prompt', params: { id: p.id } } : '/new/prompt');
  }, []);
  const pick = useCallback((p: Prompt) => {
    pickPrompt(p);
    goBack('/new');
  }, []);
  return (
    <SheetScreen
      scroll={false}
      testID="prompts-picker"
      header={
        <SheetHeader
          title="Saved Prompts"
          onBack={() => goBack('/new')}
          right={<CircleButton icon="plus" label="New prompt" onPress={() => edit()} testID="prompt-add" />}
        />
      }
    >
      <PromptLibrary mode="pick" onEdit={edit} onPick={pick} bottomPadding={insets.bottom + 24} />
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  gap: { height: 8 },
});
