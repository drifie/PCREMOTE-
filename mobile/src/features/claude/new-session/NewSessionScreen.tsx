/**
 * New Session sheet (design v2-02, middle phone): glass ✕ · "New Session" · cobalt round Start (the only start
 * action). Folder row (→ folder picker) + recent-folder chips, a borderless Notes-style prompt, and the keyboard
 * accessory bar: Saved prompts · Photo · Folder. Photos upload as soon as they're picked (POST /api/claude/attachments)
 * and show as thumbnails above the bar; Start waits for them and sends their ids. Start → POST /api/claude/sessions → the chat.
 * Route params (optional): cwd, prompt — e.g. a deep link "new session in this folder".
 */
import { router, usePreventRemove } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance, type TextInputInstance } from 'react-native';
import { CircleButton, errorMessage, haptic, SheetHeader, SheetScreen, toast, useInsets, useKeyboardInset } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { colors, layout, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import { AttachmentStrip } from '../attachments/AttachmentStrip';
import { demoAttachments, type DemoPhotos } from '../attachments/demo';
import { useAttachments } from '../attachments/useAttachments';
import { confirmAsync } from '../confirm';
import { usePickedPrompt } from '../prompts/picked';
import { flatten } from '../sessions/model';
import { useSessionsQuery } from '../sessions/useSessions';

import { AccessoryBar } from './AccessoryBar';
import { FolderField } from './FolderField';
import { usePickedFolder } from './handoff';
import { canStart, folderChips, recentFolders } from './model';
import { isStartTimeout, startTimeoutMessage, useStartSession } from './useStartSession';

/** Server limit for a prompt (prompts/types.ts TEXT_MAX_CHARS). */
const PROMPT_MAX = 50_000;

export interface NewSessionScreenProps {
  initialCwd?: string;
  initialPrompt?: string;
  /** Mock mode only: start with sample photos attached (screenshots). */
  demoPhotos?: boolean | DemoPhotos;
}

/** Web screenshots only: no browser focus ring on text fields (iOS has none). */
const NO_OUTLINE = Platform.OS === 'web' ? ({ outlineStyle: 'none', outlineWidth: 0 } as object) : {};

export function NewSessionScreen({ initialCwd, initialPrompt, demoPhotos = false }: NewSessionScreenProps) {
  const insets = useInsets();
  const { pcName } = useConnection();
  /** Covered by the keyboard: our own padding — KeyboardAvoidingView mis-measures inside a form sheet (see the hook). */
  const keyboardInset = useKeyboardInset();
  const keyboard = keyboardInset > 0;
  const sessions = useSessionsQuery();
  const start = useStartSession();
  const attachments = useAttachments({ seed: demoPhotos ? demoAttachments(demoPhotos === true ? 'photos' : demoPhotos) : undefined });

  const [cwd, setCwd] = useState<string | null>(initialCwd?.trim() || null);
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  /** The saved prompt in use — kept only while its text is unchanged. */
  const [picked, setPicked] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  /** The owner chose a folder (or one came with the route / a saved prompt): stop following "most recent". */
  const chosen = useRef(!!initialCwd?.trim());

  const recent = useMemo(() => recentFolders(flatten(sessions.data)), [sessions.data]);
  const chips = useMemo(() => folderChips(recent, cwd), [recent, cwd]);

  // Default folder: where the owner worked last.
  useEffect(() => {
    if (!chosen.current && !cwd && recent[0]) setCwd(recent[0].cwd);
  }, [recent, cwd]);

  const choose = (path: string) => {
    chosen.current = true;
    setError(null);
    setCwd(path);
  };

  usePickedFolder(choose);
  usePickedPrompt((p) => {
    setPrompt(p.text);
    setPicked({ id: p.id, text: p.text });
    setError(null);
    if (p.cwd) choose(p.cwd);
  });

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const starting = start.isPending;
  const pc = pcName || 'your PC';
  const dirty = prompt.trim().length > 0 || attachments.items.length > 0;
  const discard = {
    title: 'Discard this session?',
    message: prompt.trim() ? 'Your prompt will be lost.' : 'The attached photos will be removed.',
    confirmLabel: 'Discard',
    destructive: true,
  };
  // Start was already sent: closing doesn't stop it on the PC — say so instead of "your prompt will be lost".
  const stillStarting = { title: `Still starting on ${pc}`, message: 'It will appear in Sessions when it’s ready.', confirmLabel: 'Close Anyway', cancelLabel: 'Wait' };
  const confirmLeave = () => (starting ? confirmAsync(stillStarting) : dirty ? confirmAsync(discard) : Promise.resolve(true));
  const leftWhileStarting = () => {
    if (starting) toast.info(`Starting on ${pc}`, 'It will appear in Sessions.');
  };
  // Sheet swipe-down (or any other way out) with a prompt typed, or while starting → ask first.
  const allowLeave = usePreventRemove((dirty || starting) && !leaving, ({ repeat }) => {
    void confirmLeave().then((ok) => {
      if (!ok) return;
      leftWhileStarting();
      setLeaving(true);
      repeat();
    });
  });

  const close = async () => {
    if (!(await confirmLeave())) return;
    leftWhileStarting();
    setLeaving(true);
    allowLeave();
    if (router.canGoBack()) router.back();
    else router.replace('/claude');
  };

  const ready = canStart(cwd, prompt) && attachments.summary.ready && !start.isPending;
  const submit = () => {
    if (!ready || !cwd) return;
    setError(null);
    // The server keeps the prompt as sent (no trim): drop stray blank lines so they reach neither Claude nor the title.
    const text = prompt.trim();
    const promptId = picked && picked.text.trim() === text ? picked.id : undefined;
    const attachmentIds = attachments.ids;
    start.mutateAsync({ cwd: cwd.trim(), prompt: text, ...(promptId ? { promptId } : {}), ...(attachmentIds.length ? { attachmentIds } : {}) }).then(
      (s) => {
        // Closed while it was starting: it shows up in Sessions on its own (the list cache was seeded).
        if (!mounted.current) return;
        haptic('success');
        setLeaving(true);
        allowLeave();
        router.replace({ pathname: '/session/[id]', params: { id: s.id } });
      },
      (err: unknown) => {
        const message = isStartTimeout(err) ? startTimeoutMessage(pcName) : errorMessage(err, pcName);
        if (!mounted.current) {
          // The sheet is gone: the "Starting on …" promise didn't hold — say so where the owner is now.
          if (isStartTimeout(err)) toast.info(`Still starting on ${pc}?`, message);
          else toast.error('The session didn’t start', message);
          return;
        }
        haptic('error');
        setError(message);
      },
    );
  };

  const startButton = start.isPending ? (
    <View style={styles.starting} accessible accessibilityLabel="Starting" testID="start-pending">
      <ActivityIndicator color="#FFFFFF" size="small" />
    </View>
  ) : (
    <CircleButton icon="arrow.up" label="Start session" variant="accent" onPress={submit} disabled={!ready} testID="start-session" />
  );

  // The prompt grows inside the scroll view (Notes-style): while typing at the end, keep the caret above the keyboard.
  const scrollRef = useRef<ScrollViewInstance>(null);
  const inputRef = useRef<TextInputInstance>(null);
  const caretEnd = useRef<number | null>(null);
  const followCaret = () => {
    if (caretEnd.current !== null && caretEnd.current >= prompt.length - 1) scrollRef.current?.scrollToEnd({ animated: true });
  };

  const openFolders = () => router.push(cwd ? { pathname: '/new/folder', params: { path: cwd } } : '/new/folder');

  return (
    <SheetScreen
      scroll={false}
      contentStyle={{ paddingBottom: keyboardInset }}
      testID="new-session"
      header={<SheetHeader title="New Session" left={<CircleButton icon="xmark" label="Close" onPress={close} testID="new-close" />} right={startButton} />}
    >
      <ScrollView ref={scrollRef} style={styles.flex} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={styles.content}>
        <FolderField cwd={cwd} chips={chips} onOpenPicker={openFolders} onChip={choose} />
        <TextInput
          ref={inputRef}
          value={prompt}
          onChangeText={(t) => {
            setPrompt(t);
            setError(null);
          }}
          placeholder="What should Claude do?"
          placeholderTextColor={colors.text3}
          style={styles.prompt}
          // What was sent can't change any more while it starts.
          editable={!starting}
          multiline
          autoFocus
          maxLength={PROMPT_MAX}
          textAlignVertical="top"
          scrollEnabled={false}
          onSelectionChange={(e) => {
            caretEnd.current = e.nativeEvent.selection.end;
          }}
          onContentSizeChange={followCaret}
          accessibilityLabel="Prompt"
          testID="new-prompt"
        />
        <AttachmentStrip
          items={attachments.items}
          onRemove={attachments.remove}
          onRetry={attachments.retry}
          size={58}
          inset={layout.side}
          showStatus
          style={styles.photos}
        />
        {error ? (
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite" testID="new-error">
            {error}
          </Text>
        ) : null}
        {/* The empty paper below the prompt (and its photos) still puts the caret in the prompt, like Notes. */}
        <Pressable style={styles.flex} onPress={() => inputRef.current?.focus()} accessible={false} importantForAccessibility="no" testID="new-prompt-filler" />
      </ScrollView>
      <AccessoryBar
        onPrompts={() => router.push('/new/prompts')}
        onPhoto={attachments.full ? undefined : attachments.add}
        photoCount={attachments.items.length}
        onFolder={openFolders}
        bottomInset={keyboard ? 0 : insets.bottom}
      />
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, paddingBottom: 16 },
  prompt: { ...NO_OUTLINE, ...type.body, fontSize: 16.5, lineHeight: 24, color: colors.text, minHeight: 92, paddingHorizontal: layout.side, paddingTop: 14, paddingBottom: 12 },
  error: { ...type.secondary, color: TEXT_COLORS.red, paddingHorizontal: layout.side },
  photos: { paddingBottom: 12 },
  starting: { width: layout.circleButton, height: layout.circleButton, borderRadius: layout.circleButton / 2, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
});
