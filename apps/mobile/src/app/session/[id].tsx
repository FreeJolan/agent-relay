import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { ArrowDown, Copy, Ellipsis, Files, GitCompareArrows, Minimize2, Pencil, RefreshCw } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { KeyboardAvoidingView, KeyboardController } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { artifactRelativePath } from '../../artifact-path';
import { Composer, type ComposerHandle } from '../../components/Composer';
import { MarkdownLinkContext, MarkdownSessionContext } from '../../components/Markdown';
import { PendingCard } from '../../components/PendingCard';
import { ActionSheet, Sheet } from '../../components/Sheet';
import { StatusDot } from '../../components/SessionRow';
import { useToast } from '../../components/Toast';
import {
  OutgoingActionsContext,
  previousTodoLists,
  TranscriptContext,
  TranscriptRow,
  TranscriptSkeleton,
  type OutgoingActions,
  type TranscriptInfo,
} from '../../components/Transcript';
import { Button, IconButton, NavBar, StateView } from '../../components/ui';
import { agentName, statusLabel } from '../../format';
import { useT } from '../../i18n';
import { useHistory, useNow, useOutgoing, useRelay, useSession } from '../../relay/RelayProvider';
import { writeCached } from '../../relay/history-cache';
import { useSessionOptions } from '../../relay/session-options';
import { radius, space, type, useTheme } from '../../theme';
import { buildRows, keyEvents, type Row } from '../../transcript';

export default function SessionScreen() {
  const t = useTheme();
  const tr = useT();
  const toast = useToast();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { watch, connection, loadOlder, readSession, store, retryMessage, takeBackMessage, discardMessage } = useRelay();
  const session = useSession(id);
  const history = useHistory(id);
  const outgoing = useOutgoing(id);
  const composerRef = useRef<ComposerHandle>(null);
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<Row>>(null);
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const { act } = useRelay();
  const { options, pending: optionsPending, set: setOption } = useSessionOptions(id, Boolean(session?.canSend));
  const modelLabel = options?.models?.find((m) => m.id === options.model)?.label ?? options?.model;
  const now = useNow(10_000);

  // Antigravity replies link the documents they wrote by absolute path; open those that are this
  // conversation's artifacts.
  const openLink = useCallback(
    (href: string) => {
      const conversationId = id?.startsWith('antigravity:') ? id.slice('antigravity:'.length) : undefined;
      if (!conversationId || !/^(file:\/\/)?\//i.test(href)) return undefined;
      const rel = artifactRelativePath(href, conversationId, '');
      return rel ? () => router.push({ pathname: '/file', params: { id, path: rel } }) : undefined;
    },
    [id],
  );

  // Ask the Mac to push this session's history while the screen is focused.
  useFocusEffect(
    useCallback(() => {
      watch(id);
      return () => watch(null);
    }, [id, watch]),
  );

  // Keep what the Mac sent for next time: the session then opens at once while the Mac sends only
  // what changed. Written a moment after the updates settle, and when the screen closes.
  useEffect(() => {
    if (!history || history.cached) return;
    const timer = setTimeout(() => writeCached(id, { history: { events: history.events, hasMore: history.hasMore, stable: history.stable } }), 2_000);
    return () => clearTimeout(timer);
  }, [id, history]);
  useEffect(
    () => () => {
      const last = store.history(id);
      if (last && !last.cached) writeCached(id, { history: { events: last.events, hasMore: last.hasMore, stable: last.stable } });
    },
    [id, store],
  );

  // A new question or approval needs the screen: put the keyboard away.
  const pendingId = session?.pending?.id;
  useEffect(() => {
    if (pendingId) void KeyboardController.dismiss();
  }, [pendingId]);

  // Older pages: requested when the list is scrolled to the top (the end of an inverted list).
  const page = `${history?.events[0]?.seq ?? ''}:${history?.hasMore ?? ''}`;
  const [requestedFrom, setRequestedFrom] = useState<string | null>(null);
  const loadingOlder = requestedFrom === page;
  const onEndReached = useCallback(() => {
    if (loadingOlder || !history?.hasMore) return;
    if (loadOlder(id)) setRequestedFrom(page);
  }, [history?.hasMore, id, loadOlder, loadingOlder, page]);

  // Turns the user opened.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggleTurn = useCallback((turn: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(turn)) next.delete(turn);
      else next.add(turn);
      return next;
    });
  }, []);

  // The last turn is in progress while the agent works or waits for an answer from you. A message
  // just sent counts too: the Mac reports the session as running a moment later.
  const lastEvent = history?.events.at(-1);
  const justSent = lastEvent?.kind === 'user_msg' && lastEvent.ts !== undefined && now - lastEvent.ts < 120_000;
  const live =
    session?.status === 'running' || (justSent && session?.status === 'idle')
      ? 'running'
      : session && (session.pending || session.status === 'waiting_answer' || session.status === 'needs_approval' || session.status === 'waiting_desktop')
        ? 'waiting'
        : false;
  // A message now waits for the agent: it is at work or waiting on someone, or one just sent is on its
  // way (that one starts the turn).
  const busy = live !== false || outgoing.some((m) => m.state !== 'failed');
  const events = history?.events;
  const outgoingActions: OutgoingActions = useMemo(
    () => ({
      retry: retryMessage,
      edit: (messageId) => {
        // Only with the message box on screen to take it.
        const composer = composerRef.current;
        if (!composer) return;
        const draft = takeBackMessage(messageId);
        if (draft) composer.restore(draft);
      },
      discard: discardMessage,
    }),
    [retryMessage, takeBackMessage, discardMessage],
  );
  const info: TranscriptInfo = useMemo(
    () => ({
      sessionId: id,
      agent: session ? agentName(session) : '',
      ...(session?.project ? { project: session.project } : {}),
      previousTodos: previousTodoLists(keyEvents(events ?? [])),
    }),
    [id, session, events],
  );
  // Newest at the bottom; an inverted list keeps the view pinned there as rows arrive.
  const allRows = useMemo(() => buildRows(events ?? [], live, open, outgoing).reverse(), [events, live, open, outgoing]);

  // While you read older messages of a running session, newer rows are held back: inserting them at
  // the bottom would push what you are reading up the screen. They show up once you are back at the
  // bottom, or when you tap the arrow. (maintainVisibleContentPosition would do this natively, but on
  // Android it made the oldest end of an inverted list unreachable.)
  const [frozenKey, setFrozenKey] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const frozenAt = frozenKey ? allRows.findIndex((row) => row.key === frozenKey) : -1;
  const rows = frozenAt > 0 ? allRows.slice(frozenAt) : allRows;
  const newCount = frozenAt > 0 ? frozenAt : 0;
  const newestKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Not a message still on its way: its row gives way to the real one, and the hold would end with it.
    newestKey.current = rows.find((row) => !row.key.startsWith('out-'))?.key;
  });
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y; // 0 = the newest row (inverted list)
    setAway(y > 240);
    if (y > 240) setFrozenKey((key) => key ?? newestKey.current ?? null);
    else if (y < 40) setFrozenKey(null);
  }, []);
  const jumpToNewest = useCallback(() => {
    setFrozenKey(null);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  const subtitle = session ? (
    <View style={styles.subtitle}>
      <StatusDot session={session} />
      <Text style={[type.navSubtitle, { color: t.muted, flexShrink: 1 }]} numberOfLines={1}>
        {[agentName(session), modelLabel, session.project, statusLabel(session.status, tr)].filter(Boolean).join(' · ')}
      </Text>
    </View>
  ) : undefined;

  const changesLabel = session?.source === 'antigravity' ? tr('changes.artifacts') : tr('changes.title');

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <NavBar
        title={session?.title ?? tr('session.title')}
        subtitle={subtitle}
        border
        onTitlePress={() => setMenu(true)}
        right={[
          session && !session.noHistory ? (
            <IconButton
              key="changes"
              icon={session.source === 'antigravity' ? Files : GitCompareArrows}
              label={changesLabel}
              onPress={() => router.push({ pathname: '/changes/[id]', params: { id } })}
            />
          ) : null,
          <IconButton key="more" icon={Ellipsis} label={tr('common.more')} onPress={() => setMenu(true)} />,
        ]}
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <TranscriptContext.Provider value={info}>
          <OutgoingActionsContext.Provider value={outgoingActions}>
          <MarkdownSessionContext.Provider value={id}>
            <MarkdownLinkContext.Provider value={openLink}>
              {session?.noHistory ? (
                <StateView body={tr('session.noHistory')} />
              ) : !history && !outgoing.length ? (
                connection.status === 'online' || connection.status === 'connecting' ? (
                  <TranscriptSkeleton />
                ) : (
                  <StateView body={tr('session.waitingMac')} />
                )
              ) : (
                <View style={{ flex: 1 }}>
                  <FlatList
                    ref={listRef}
                    inverted
                    data={rows}
                    keyExtractor={(row) => row.key}
                    renderItem={({ item }) => <TranscriptRow row={item} onToggleTurn={toggleTurn} />}
                    onScroll={onScroll}
                    scrollEventThrottle={100}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode="interactive"
                    contentContainerStyle={{ paddingTop: space.md, paddingBottom: space.sm }}
                    onEndReached={onEndReached}
                    onEndReachedThreshold={0.4}
                    ListEmptyComponent={<StateView body={tr('session.empty')} />}
                    ListFooterComponent={
                      !history ? undefined : history.hasMore ? (
                        <View style={styles.older}>
                          {loadingOlder ? (
                            <ActivityIndicator />
                          ) : (
                            <Text style={[type.small, { color: t.accent }]} onPress={onEndReached}>
                              {tr('session.loadOlder')}
                            </Text>
                          )}
                        </View>
                      ) : (
                        <Text style={[type.meta, styles.older, { color: t.faint }]}>
                          {history.stable ? tr('session.start') : tr('session.showingRecent', { count: history.events.length })}
                        </Text>
                      )
                    }
                  />
                  {away || newCount > 0 ? (
                    <Pressable
                      onPress={jumpToNewest}
                      accessibilityRole="button"
                      accessibilityLabel={tr('session.jumpToLatest')}
                      style={[styles.jump, { backgroundColor: t.card, borderColor: t.line }]}
                    >
                      <ArrowDown size={18} color={t.text} />
                      {newCount > 0 ? (
                        <View style={[styles.jumpBadge, { backgroundColor: t.accent }]}>
                          <Text style={[type.badge, { color: '#fff' }]}>{newCount > 99 ? '99+' : newCount}</Text>
                        </View>
                      ) : null}
                    </Pressable>
                  ) : null}
                </View>
              )}
            </MarkdownLinkContext.Provider>
          </MarkdownSessionContext.Provider>
          </OutgoingActionsContext.Provider>
        </TranscriptContext.Provider>
        {session?.pending ? <PendingCard key={session.pending.id} session={session} pending={session.pending} /> : null}
        {session && !session.pending && session.status === 'waiting_desktop' && session.source === 'codex' ? (
          <Text style={[type.small, styles.desktopOnly, { color: t.warn, backgroundColor: t.warnSoft }]}>{tr('session.codexWaiting')}</Text>
        ) : null}
        {session && !session.pending && session.status === 'waiting_answer' ? (
          <Text style={[type.small, styles.desktopOnly, { color: t.warn, backgroundColor: t.warnSoft }]}>{tr('session.desktopOnly')}</Text>
        ) : null}
        {session?.canSend ? (
          <Composer
            ref={composerRef}
            session={session}
            busy={busy}
            bottomInset={insets.bottom}
            options={options}
            optionsPending={optionsPending}
            setOption={setOption}
            onSent={jumpToNewest}
          />
        ) : (
          <View style={[styles.readOnly, { borderColor: t.line, paddingBottom: space.md + insets.bottom }]}>
            <Text style={[type.small, { color: t.muted, textAlign: 'center' }]}>
              {!session
                ? tr('session.notListed')
                : session.source === 'codex'
                  ? tr('session.readOnly.codex')
                  : session.surface === 'terminal'
                    ? tr('session.readOnly.terminal')
                    : tr('session.readOnly.other')}
            </Text>
          </View>
        )}
      </KeyboardAvoidingView>
      <ActionSheet
        visible={menu}
        onClose={() => setMenu(false)}
        title={session?.title}
        actions={[
          ...(session && !session.noHistory
            ? [{ icon: session.source === 'antigravity' ? Files : GitCompareArrows, title: changesLabel, onPress: () => router.push({ pathname: '/changes/[id]', params: { id } }) }]
            : []),
          ...(options?.rename ? [{ icon: Pencil, title: tr('session.rename'), onPress: () => setTimeout(() => setRenaming(session?.title ?? ''), 300) }] : []),
          ...(options?.compact
            ? [
                {
                  icon: Minimize2,
                  title: tr('session.compact'),
                  description: tr('composer.compactDescription'),
                  onPress: () => {
                    toast(tr('composer.compacting'));
                    void act({ type: 'compact_session', sessionId: id }, 200_000).then((r) =>
                      r.ok ? toast(tr('composer.compacted')) : toast(r.error ?? tr('composer.sendFailed'), 'error'),
                    );
                  },
                },
              ]
            : []),
          { icon: RefreshCw, title: tr('session.refresh'), onPress: () => void readSession(id) },
          {
            icon: Copy,
            title: tr('session.copyTitle'),
            onPress: async () => {
              await Clipboard.setStringAsync(session?.title ?? '');
              toast(tr('chat.copied'));
            },
          },
        ]}
      />
      <Sheet visible={renaming !== null} onClose={() => setRenaming(null)} title={tr('session.rename')}>
        <View style={styles.renameBox}>
          <TextInput
            value={renaming ?? ''}
            onChangeText={setRenaming}
            autoFocus
            maxLength={200}
            selectTextOnFocus
            style={[styles.renameInput, { color: t.text, backgroundColor: t.card }]}
          />
          <Button
            title={tr('common.save')}
            disabled={!renaming?.trim()}
            onPress={() => {
              const name = renaming?.trim() ?? '';
              setRenaming(null);
              // The new name shows at once; the old one comes back if the Mac refuses.
              store.setLocal(id, { title: name }, 20_000);
              void act({ type: 'rename_session', sessionId: id, name }).then((r) => {
                if (r.ok) return;
                store.dropLocal(id, 'title');
                toast(r.error ?? tr('composer.sendFailed'), 'error');
              });
            }}
          />
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  renameBox: { paddingHorizontal: space.lg, gap: space.md },
  renameInput: { fontSize: 16, borderRadius: radius.control, paddingHorizontal: space.md, paddingVertical: 12 },
  subtitle: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  older: { alignItems: 'center', paddingVertical: space.lg, textAlign: 'center' },
  jump: {
    position: 'absolute',
    right: space.md,
    bottom: space.md,
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  jumpBadge: { position: 'absolute', top: -6, right: -6, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  desktopOnly: { marginHorizontal: space.md, marginBottom: space.sm, borderRadius: radius.control, padding: space.md, overflow: 'hidden' },
  readOnly: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.lg, paddingTop: space.md },
});
