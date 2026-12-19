/**
 * Add / edit a saved prompt. Same calm form as the New Session sheet: plain rows with hairlines (Title, Folder),
 * then a Notes-style prompt field. Save = the one cobalt round button; Delete (edit only) at the bottom.
 *   variant "tab"   — (tabs)/claude/prompt (pushed in the Claude tab)
 *   variant "sheet" — new/prompt (inside the New Session sheet)
 * Unsaved edits are guarded on every way out: the glass ‹, the iOS edge swipe-back and the sheet's swipe-down
 * (usePreventRemove) all ask "Discard changes?" first.
 */
import { usePreventRemove } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import {
  CircleButton,
  ErrorState,
  errorMessage,
  haptic,
  PillButton,
  Screen,
  SheetHeader,
  SheetScreen,
  SkeletonRows,
  toast,
  TopBar,
} from '@/core/ui';
import { ApiError } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { colors, layout, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import { confirmAsync } from '../confirm';
import { PROMPT_TITLE_MAX, type Prompt } from '../types';
import { useDeletePrompt, usePrompt, useSavePrompt } from './usePrompts';

export interface PromptEditorProps {
  /** Prompt to edit; undefined = new prompt. */
  id?: string;
  variant: 'tab' | 'sheet';
  /** Leave the editor (after save / delete / cancel). */
  onDone: () => void;
}

interface Form {
  title: string;
  text: string;
  cwd: string;
}

const EMPTY_FORM: Form = { title: '', text: '', cwd: '' };

function toForm(p: Prompt | undefined): Form {
  return p ? { title: p.title, text: p.text, cwd: p.cwd ?? '' } : EMPTY_FORM;
}

function same(a: Form, b: Form): boolean {
  return a.title === b.title && a.text === b.text && a.cwd.trim() === b.cwd.trim();
}

export function PromptEditor({ id, variant, onDone }: PromptEditorProps) {
  const { pcName } = useConnection();
  const remove = useDeletePrompt();
  // Once the prompt is being deleted, never fetch it again (it would 404 and flash "Prompt not found" on the way out).
  const prompt = usePrompt(id, { enabled: !remove.isPending && !remove.isSuccess });
  const save = useSavePrompt(id);
  const [form, setForm] = useState<Form>(() => toForm(prompt.data));
  const [base, setBase] = useState<Form>(() => toForm(prompt.data));
  const [error, setError] = useState<string | null>(null);
  const touched = useRef(false);
  /** Set when the editor is closing on purpose (saved / deleted / discarded) — no more discard question. */
  const [leaving, setLeaving] = useState(false);

  // Fill the form once the prompt arrives (unless the owner already started typing).
  useEffect(() => {
    if (prompt.data && !touched.current) {
      setForm(toForm(prompt.data));
      setBase(toForm(prompt.data));
    }
  }, [prompt.data]);

  const editing = !!id;
  const dirty = !same(form, base);
  const valid = form.title.trim().length > 0 && form.text.trim().length > 0;
  const busy = save.isPending || remove.isPending;
  const title = editing ? 'Edit Prompt' : 'New Prompt';

  const discardOptions = { title: 'Discard changes?', message: 'Your edits to this prompt will be lost.', confirmLabel: 'Discard', destructive: true };

  // Swipe-back / sheet swipe-down / any other navigation away while there are unsaved edits → ask first.
  const allowLeave = usePreventRemove(dirty && !leaving, ({ repeat }) => {
    void confirmAsync(discardOptions).then((ok) => {
      if (!ok) return;
      setLeaving(true);
      repeat();
    });
  });

  /** Close on purpose: drop the guard first so our own navigation isn't stopped by it. */
  const leave = () => {
    setLeaving(true);
    allowLeave();
    onDone();
  };

  const set = (key: keyof Form) => (value: string) => {
    touched.current = true;
    setError(null);
    setForm((f) => ({ ...f, [key]: value }));
  };

  const submit = () => {
    if (!valid || busy) return;
    setError(null);
    save.mutate(
      { title: form.title.trim(), text: form.text, cwd: form.cwd.trim() || null },
      {
        onSuccess: () => {
          toast.success(editing ? 'Prompt saved' : 'Prompt added');
          leave();
        },
        onError: (err) => {
          haptic('error');
          setError(errorMessage(err, pcName));
        },
      },
    );
  };

  const cancel = async () => {
    if (dirty && !(await confirmAsync(discardOptions))) return;
    leave();
  };

  const destroy = async () => {
    if (!id) return;
    const ok = await confirmAsync({ title: `Delete “${form.title || 'this prompt'}”?`, message: 'This prompt is removed from your PC.', confirmLabel: 'Delete', destructive: true });
    if (!ok) return;
    remove.mutate(id, {
      onSuccess: () => {
        toast.success('Prompt deleted');
        leave();
      },
      onError: (err) => {
        haptic('error');
        setError(errorMessage(err, pcName));
      },
    });
  };

  // The prompt field grows with its text (Notes-style): while typing at the end, keep the caret above the keyboard.
  const scrollRef = useRef<ScrollViewInstance>(null);
  const caretEnd = useRef<number | null>(null);
  const followCaret = () => {
    if (caretEnd.current !== null && caretEnd.current >= form.text.length - 1) scrollRef.current?.scrollToEnd({ animated: true });
  };

  const saveButton = (
    <CircleButton icon="checkmark" label={editing ? 'Save prompt' : 'Add prompt'} variant="accent" onPress={submit} disabled={!valid || busy || (editing && !dirty)} testID="prompt-save" />
  );
  const back = <CircleButton icon="chevron.left" label="Cancel" onPress={cancel} testID="prompt-cancel" />;

  let body;
  if (editing && prompt.isPending) body = <SkeletonRows count={3} />;
  else if (editing && prompt.isError && !prompt.data) {
    const gone = prompt.error instanceof ApiError && prompt.error.status === 404;
    body = (
      <ErrorState
        error={prompt.error}
        pcName={pcName}
        title={gone ? 'Prompt not found' : 'Couldn’t load the prompt'}
        message={gone ? 'It was deleted on your PC or from another phone.' : undefined}
        onRetry={gone ? undefined : () => prompt.refetch()}
        retrying={prompt.isRefetching}
      />
    );
  } else
    body = (
      <View>
        <View style={styles.row}>
          <TextInput
            value={form.title}
            onChangeText={set('title')}
            placeholder="Title"
            placeholderTextColor={colors.text3}
            style={styles.titleInput}
            maxLength={PROMPT_TITLE_MAX}
            returnKeyType="next"
            accessibilityLabel="Title"
            autoFocus={!editing}
            testID="prompt-title"
          />
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>Folder</Text>
          <TextInput
            value={form.cwd}
            onChangeText={set('cwd')}
            placeholder="Any folder"
            placeholderTextColor={colors.text3}
            // Paths are mono; the empty field's "Any folder" placeholder is plain text, like the other placeholders.
            style={form.cwd ? styles.folderInput : styles.folderEmpty}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Folder (optional)"
            accessibilityHint="A folder on your PC like D:\Projects\invoice-tool"
            testID="prompt-folder"
          />
        </View>
        <TextInput
          value={form.text}
          onChangeText={set('text')}
          placeholder="What should Claude do?"
          placeholderTextColor={colors.text3}
          style={styles.textInput}
          multiline
          textAlignVertical="top"
          scrollEnabled={false}
          onSelectionChange={(e) => {
            caretEnd.current = e.nativeEvent.selection.end;
          }}
          onContentSizeChange={followCaret}
          accessibilityLabel="Prompt"
          testID="prompt-text"
        />
        {error ? (
          <Text style={styles.error} accessibilityRole="alert" accessibilityLiveRegion="polite" testID="prompt-error">
            {error}
          </Text>
        ) : null}
        {editing ? (
          <PillButton title="Delete Prompt" variant="destructive" icon="trash" onPress={destroy} disabled={busy} style={styles.delete} testID="prompt-delete" />
        ) : null}
      </View>
    );

  if (variant === 'sheet') {
    return (
      <SheetScreen keyboard scrollRef={scrollRef} testID="prompt-editor" header={<SheetHeader title={title} left={back} right={saveButton} />}>
        {body}
      </SheetScreen>
    );
  }
  return (
    <Screen keyboard scrollRef={scrollRef} testID="prompt-editor" topBar={<TopBar left={back} title={title} titleAlwaysVisible right={saveButton} />} contentStyle={styles.tabContent}>
      {body}
    </Screen>
  );
}

/** Web screenshots only: no browser focus ring on text fields (iOS has none). */
const NO_OUTLINE = Platform.OS === 'web' ? ({ outlineStyle: 'none', outlineWidth: 0 } as object) : {};

const styles = StyleSheet.create({
  tabContent: { paddingTop: 8 },
  row: {
    minHeight: 52,
    marginHorizontal: layout.side,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  label: { ...type.body, color: colors.text },
  titleInput: { ...NO_OUTLINE, flex: 1, fontSize: 20, fontWeight: '700', letterSpacing: -0.3, color: colors.text, paddingVertical: 14 },
  folderInput: { ...NO_OUTLINE, flex: 1, ...type.mono, fontSize: 14, color: colors.text, paddingVertical: 14, textAlign: 'right' },
  folderEmpty: { ...NO_OUTLINE, flex: 1, fontSize: 16, fontWeight: '400', color: colors.text, paddingVertical: 14, textAlign: 'right' },
  textInput: { ...NO_OUTLINE, ...type.body, color: colors.text, minHeight: 180, paddingHorizontal: layout.side, paddingTop: 16, paddingBottom: 16 },
  error: { ...type.secondary, color: TEXT_COLORS.red, paddingHorizontal: layout.side, marginTop: 4 },
  delete: { marginHorizontal: layout.side, marginTop: 28 },
});
