/**
 * Chat with one Claude session — full screen, no tab bar (design v2-01, middle phone).
 * Glass ‹ · project + status · glass ■ stop; the conversation (history + live) in an inverted list that starts at
 * the top like the design and stays pinned to the newest message; the composer at the bottom, above the keyboard.
 * Send = POST …/messages (resumes an old session); the bubble shows at once and settles when the PC confirms.
 * Photos: the composer's photo button uploads them first (POST /api/claude/attachments) and the send carries their ids.
 * While Claude waits for an answer, the composer becomes the glass approval panel (Deny / Allow / Always allow).
 */
import { router } from 'expo-router';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { isLockOpen, useAnnounce, useLock } from '@/core/lock';
import { EmptyState, ErrorState, errorMessage, Glass, haptic, PillButton, SkeletonRows, toast, useInsets } from '@/core/ui';
import { ApiError } from '@/shared/api';
import { useConnection } from '@/shared/events';
import { colors, layout, radius, type } from '@/shared/tokens';
import { Approval } from '../approval/Approval';
import { approvalDetail, approvalTitle } from '../approval/model';
import { AttachmentStrip } from '../attachments/AttachmentStrip';
import { demoAttachments, type DemoPhotos } from '../attachments/demo';
import type { Attachment } from '../attachments/model';
import { useAttachments } from '../attachments/useAttachments';
import { usePermissionsQuery } from '../sessions/useSessions';
import { useKeyboardVisible } from '../useKeyboardVisible';
import { ChatHeader } from './ChatHeader';
import { Composer } from './Composer';
import { MessageRow, gapAbove } from './MessageRow';
import { chatItems, chatStatus, deliveredCopy, findEcho, isRefused, newestFirst, restoredDraft, settleEcho, type ChatItem, type PendingImage, type PendingMessage } from './model';
import { getDraft, saveDraft, usePending } from './outbox';
import { useChatEvents, useMessages, useSendMessage, useSession, useStopSession } from './useChat';

let localSeq = 0;

/** A refused message's photos, back as (already uploaded) strip items. */
function asAttachments(images: readonly PendingImage[]): Attachment[] {
  return images.map((i, n) => ({
    key: `restored-${n}`,
    uri: i.uri,
    name: i.name ?? 'photo.jpg',
    type: i.type ?? 'image/jpeg',
    state: 'ready',
    progress: 1,
    id: i.id,
    bytes: i.bytes,
  }));
}

/** A message's first words for a toast about it. */
function snippet(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return 'Your photos';
  return t.length > 60 ? `“${t.slice(0, 60)}…”` : `“${t}”`;
}

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/claude');
}

function Working() {
  return (
    <View style={styles.working} accessible accessibilityLabel="Claude is working" accessibilityLiveRegion="polite" testID="chat-working">
      <ActivityIndicator size="small" color={colors.text3} />
      <Text style={styles.workingText}>Working…</Text>
    </View>
  );
}

/** Claude waits for an answer but the question couldn't be loaded: say so, with a way to load it again. */
function QuestionError({ onRetry, retrying, bottomInset }: { onRetry: () => void; retrying: boolean; bottomInset: number }) {
  return (
    <View style={[styles.questionWrap, { paddingBottom: bottomInset + 8 }]} testID="approval-load-error">
      <Glass radius={radius.panel} elevated style={styles.questionPanel}>
        <Text style={styles.questionText} accessibilityRole="alert">
          Claude is waiting for your answer, but the question didn’t load.
        </Text>
        <PillButton title="Couldn’t load the question · Try again" variant="tertiary" onPress={onRetry} loading={retrying} testID="approval-load-retry" />
      </Glass>
    </View>
  );
}

export interface ChatScreenProps {
  id: string;
  /** Mock mode only: start with sample photos in the composer (screenshots of the attachment strip). */
  demoPhotos?: boolean | DemoPhotos;
}

export function ChatScreen({ id, demoPhotos = false }: ChatScreenProps) {
  const insets = useInsets();
  const { pcName } = useConnection();
  const session = useSession(id);
  const messages = useMessages(id);
  const permissions = usePermissionsQuery();
  const send = useSendMessage(id);
  const stop = useStopSession(id);
  const keyboard = useKeyboardVisible();
  const listRef = useRef<FlatList<ChatItem>>(null);
  // The draft and the messages on their way live outside the screen (outbox.ts): leaving the chat while a send is
  // still going (or with a half-typed message) loses neither.
  const [draft, setDraftState] = useState(() => getDraft(id));
  const setDraft = useCallback(
    (next: string | ((cur: string) => string)) => {
      const value = typeof next === 'function' ? next(getDraft(id)) : next;
      saveDraft(id, value);
      setDraftState(value);
    },
    [id],
  );
  const [pending, setPending] = usePending(id);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const attachments = useAttachments({ seed: demoPhotos ? demoAttachments(demoPhotos === true ? 'photos' : demoPhotos) : undefined });
  /** Photos of messages sent from this phone (by message id) — the PC's transcript only says "[Image]". */
  const [sentPhotos, setSentPhotos] = useState<Record<string, string[]>>({});
  const rememberPhotos = useCallback((messageId: string, p: PendingMessage) => {
    const uris = p.images?.map((i) => i.uri);
    if (uris?.length) setSentPhotos((cur) => (cur[messageId] ? cur : { ...cur, [messageId]: uris }));
  }, []);

  useChatEvents(id, {
    // Runs as the bus subscription's latest callback (useBusEvent), so `pending` is the current render's.
    onEcho: (m) => {
      const i = findEcho(pending, m);
      if (i >= 0) rememberPhotos(m.id, pending[i]);
      setPending((cur) => settleEcho(cur, m));
    },
  });

  /** This session's open questions, oldest first: the panel answers the first; the rest wait their turn. */
  const questions = useMemo(() => (permissions.data ?? []).filter((p) => p.sessionId === id), [permissions.data, id]);
  const permission = questions[0];
  const status = chatStatus(session.data?.status, permission);

  // A question arrives while you're here: put the keyboard away and give a nudge — only when the panel first takes
  // the composer's place. The next queued question ("1 more") becoming current after an answer is not news: no
  // warning buzz on top of the answer's success tap, but VoiceOver still hears the new question.
  const seenQuestion = useRef<string | null | undefined>(undefined);
  // Under the Face ID lock / privacy cover nothing is read aloud (the command is protected) and nothing buzzes;
  // the question is announced once the owner unlocks.
  const announce = useAnnounce();
  const lock = useLock();
  // Only a new question id should announce: the rest (the question itself, the lock, announce) is read fresh here.
  const onQuestion = useEffectEvent((current: string | null) => {
    const before = seenQuestion.current;
    seenQuestion.current = current;
    if (before === undefined || !current || current === before) return;
    if (before === null) {
      Keyboard.dismiss();
      if (isLockOpen(lock)) haptic('warning');
    }
    // The panel takes the composer's place without moving focus: tell VoiceOver what is being asked.
    if (permission) announce(`${approvalTitle(permission)} ${approvalDetail(permission)}`);
  });
  const questionId = permission?.id ?? null;
  useEffect(() => {
    if (!permissions.data) return;
    onQuestion(questionId);
  }, [permissions.data, questionId]);
  const list = useMemo(() => newestFirst(messages.data), [messages.data]);
  const items = useMemo(() => chatItems(list, pending), [list, pending]);

  const { mutateAsync: sendAsync } = send;
  const { restore: restorePhotos } = attachments;
  const deliver = useCallback(
    (p: PendingMessage) => {
      sendAsync({ text: p.text, attachmentIds: p.images?.map((i) => i.id) }).then(
        (result) => {
          rememberPhotos(result.messageId, p);
          setPending((cur) => cur.filter((x) => x.localId !== p.localId));
          // A resume can come back under a new session id: follow the conversation there (only if still in it).
          if (result.sessionId !== id && mounted.current) router.replace({ pathname: '/session/[id]', params: { id: result.sessionId } });
        },
        (err: unknown) => {
          const here = mounted.current;
          if (isRefused(err)) {
            // Retrying the same message can't work: give it back to the composer to change, minus the bubble.
            setPending((cur) => cur.filter((x) => x.localId !== p.localId));
            setDraft((cur) => restoredDraft(p.text, cur));
            if (here && p.images?.length) restorePhotos(asAttachments(p.images), { reupload: err.code === 'attachment_not_found' });
            toast.error(here ? 'Not sent' : 'Message not sent', here ? errorMessage(err, pcName) : `${snippet(p.text)} — ${errorMessage(err, pcName)}`);
            return;
          }
          // A client timeout: the PC may have taken it (a resume can take a minute). Its echo still clears the bubble.
          const timedOut = err instanceof ApiError && err.code === 'timeout';
          // Kept in the outbox: the "Not sent · Tap to try again" bubble is there when the chat is opened again.
          setPending((cur) => cur.map((x) => (x.localId === p.localId ? { ...x, state: 'failed', error: errorMessage(err, pcName), ...(timedOut ? { timedOut } : {}) } : x)));
          if (here) haptic('error');
          else if (timedOut) toast.error('Message may not have reached the PC', `${snippet(p.text)} — open the chat to check or try again.`);
          else toast.error('Message not sent', `${snippet(p.text)} — ${errorMessage(err, pcName).replace(/\.?$/, '.')} Open the chat to try again.`);
        },
      );
    },
    [sendAsync, id, pcName, rememberPhotos, restorePhotos, setPending, setDraft],
  );

  const photos = attachments.items;
  const canSend = (draft.trim().length > 0 || attachments.ids.length > 0) && attachments.summary.ready;
  const onSend = () => {
    const text = draft.trim();
    if (!canSend) return;
    localSeq += 1;
    const images: PendingImage[] = photos
      .filter((a) => a.state === 'ready' && a.id)
      .map((a) => ({ uri: a.uri, id: a.id!, name: a.name, type: a.type, ...(a.bytes !== undefined ? { bytes: a.bytes } : {}) }));
    const p: PendingMessage = { localId: `local-${localSeq}`, text, at: new Date().toISOString(), state: 'sending', ...(images.length ? { images } : {}) };
    setPending((cur) => [...cur, p]);
    setDraft('');
    attachments.clear();
    deliver(p);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  };

  const { refetch: refetchMessages } = messages;
  const retry = useCallback(
    async (p: PendingMessage) => {
      setPending((cur) => cur.map((x) => (x.localId === p.localId ? { ...x, state: 'sending', error: undefined } : x)));
      if (p.timedOut) {
        // The phone stopped waiting, but the PC may have taken it: never send it to Claude twice.
        const fresh = await refetchMessages().catch(() => undefined);
        const copy = fresh?.data ? deliveredCopy(newestFirst(fresh.data), p) : undefined;
        if (copy) {
          rememberPhotos(copy.id, p);
          setPending((cur) => cur.filter((x) => x.localId !== p.localId));
          return;
        }
      }
      deliver({ ...p, timedOut: undefined });
    },
    [deliver, refetchMessages, rememberPhotos, setPending],
  );

  const onStop = () => {
    haptic('medium');
    stop.mutate(undefined, {
      onError: (err) => {
        if (err instanceof ApiError && err.code === 'not_running') {
          toast.info('Claude isn’t running', 'There was nothing to stop.');
          session.refetch();
        } else toast.error('Couldn’t stop Claude', errorMessage(err, pcName));
      },
    });
  };

  const renderItem = useCallback(
    ({ item, index }: { item: ChatItem; index: number }) => (
      <MessageRow item={item} gap={gapAbove(item, items[index + 1])} onRetry={retry} images={item.kind === 'message' ? sentPhotos[item.message.id] : undefined} />
    ),
    [items, retry, sentPhotos],
  );

  const { hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError } = messages;
  const loadOlder = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const notFound = (messages.error instanceof ApiError && messages.error.status === 404) || (session.error instanceof ApiError && session.error.status === 404);
  const title = session.data?.project ?? (notFound ? 'Chat' : '');

  let body;
  if (notFound) {
    body = (
      <EmptyState
        icon="bubble.left"
        title="Session not found"
        message="It may have been removed from your PC."
        actionLabel="Back to Sessions"
        onAction={() => router.replace('/claude')}
        testID="chat-not-found"
      />
    );
  } else if (messages.isPending) {
    body = <SkeletonRows count={4} testID="chat-loading" />;
  } else if (messages.isError && !messages.data) {
    body = <ErrorState error={messages.error} pcName={pcName} title="Couldn’t load the chat" onRetry={() => messages.refetch()} retrying={messages.isRefetching} />;
  } else if (items.length === 0) {
    body = <EmptyState icon="bubble.left" title="No messages yet" message="Send a message to get Claude going." testID="chat-empty" />;
  } else {
    body = (
      <FlatList
        ref={listRef}
        inverted
        data={items}
        keyExtractor={(i) => i.key}
        renderItem={renderItem}
        style={styles.flex}
        // Inverted: "flex-end" puts a short conversation at the TOP of the screen, like the design.
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        onEndReached={loadOlder}
        onEndReachedThreshold={0.4}
        ListHeaderComponent={status === 'running' ? <Working /> : <View style={styles.bottomGap} />}
        ListFooterComponent={
          isFetchingNextPage ? (
            <ActivityIndicator style={styles.older} color={colors.text3} accessibilityLabel="Loading earlier messages" testID="chat-older" />
          ) : isFetchNextPageError ? (
            <PillButton title="Couldn’t load earlier messages · Try again" variant="tertiary" onPress={() => fetchNextPage()} style={styles.older} testID="chat-older-retry" />
          ) : undefined
        }
        testID="chat-list"
      />
    );
  }

  return (
    <View style={styles.screen} testID="chat-screen">
      <ChatHeader title={title} status={status} topInset={insets.top} onBack={goBack} onStop={onStop} stopping={stop.isPending} actions={!notFound} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.flex}>{body}</View>
        {notFound ? null : permission ? (
          <Approval permission={permission} more={questions.length - 1} bottomInset={insets.bottom} />
        ) : status === 'waiting_approval' && permissions.isError ? (
          <QuestionError onRetry={() => permissions.refetch()} retrying={permissions.isFetching} bottomInset={insets.bottom} />
        ) : (
          <Composer
            value={draft}
            onChangeText={setDraft}
            onSend={onSend}
            canSend={canSend}
            onAttach={attachments.add}
            attachDisabled={attachments.full}
            placeholder={photos.length ? 'Add a message' : undefined}
            top={photos.length ? <AttachmentStrip items={photos} onRemove={attachments.remove} onRetry={attachments.retry} size={60} showStatus /> : undefined}
            bottomInset={keyboard ? 0 : insets.bottom}
          />
        )}
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  flex: { flex: 1 },
  listContent: { flexGrow: 1, justifyContent: 'flex-end', paddingBottom: 4 },
  bottomGap: { height: 16 },
  working: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: layout.side + 8, paddingTop: 18, paddingBottom: 16 },
  workingText: { ...type.secondary, color: colors.text3 },
  older: { alignSelf: 'center', marginVertical: 16 },
  questionWrap: { paddingHorizontal: layout.side - 10, paddingTop: 8 },
  questionPanel: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 4, alignItems: 'center' },
  questionText: { ...type.secondary, color: colors.text2, textAlign: 'center', paddingHorizontal: 4 },
});
