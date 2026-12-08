import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Platform, Pressable, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { KeyboardAvoidingView, KeyboardController } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { artifactRelativePath } from '../../artifact-path';
import { Composer } from '../../components/Composer';
import { MarkdownLinkContext } from '../../components/Markdown';
import { HistoryRow, toItems, type HistoryItem } from '../../components/HistoryItems';
import { PendingCard } from '../../components/PendingCard';
import { StatusPill } from '../../components/SessionRow';
import { agentLabel, relativeTime } from '../../format';
import { useT } from '../../i18n';
import { useHistory, useNow, useRelay, useSession } from '../../relay/RelayProvider';
import { useTheme } from '../../theme';

export default function SessionScreen() {
  const t = useTheme();
  const tr = useT();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { watch, connection, loadOlder } = useRelay();
  const session = useSession(id);
  const history = useHistory(id);
  const now = useNow(15_000);
  const listRef = useRef<FlatList<HistoryItem>>(null);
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
  const insets = useSafeAreaInsets();
  // Native stack header: status bar + navigation bar (44 pt iOS, 56 dp Android).
  const headerHeight = insets.top + (Platform.OS === 'ios' ? 44 : 56);

  // Ask the Mac to push this session's history while the screen is focused.
  useFocusEffect(
    useCallback(() => {
      watch(id);
      return () => watch(null);
    }, [id, watch]),
  );

  // A new question or approval needs the screen: put the keyboard away.
  const pendingId = session?.pending?.id;
  useEffect(() => {
    if (pendingId) void KeyboardController.dismiss();
  }, [pendingId]);

  // Older pages: requested when the list is scrolled to the top (the end of an inverted list).
  // A request is pending until the page it was made from changes (an older page arrived).
  const page = `${history?.events[0]?.seq ?? ''}:${history?.hasMore ?? ''}`;
  const [requestedFrom, setRequestedFrom] = useState<string | null>(null);
  const loadingOlder = requestedFrom === page;
  const onEndReached = useCallback(() => {
    if (loadingOlder || !history?.hasMore) return;
    if (loadOlder(id)) setRequestedFrom(page);
  }, [history?.hasMore, id, loadOlder, loadingOlder, page]);

  // Newest at the bottom; an inverted list keeps the view pinned there as items arrive.
  const allItems = useMemo(() => toItems(history?.events ?? [], tr).reverse(), [history, tr]);
  // While you read older messages of a running session, newer ones are held back: inserting them at
  // the bottom would push what you are reading up the screen. They show up once you are back at the
  // bottom, or when you tap the "new messages" button. (maintainVisibleContentPosition would do
  // this natively, but on Android it made the oldest end of an inverted list unreachable.)
  const [frozenKey, setFrozenKey] = useState<string | null>(null);
  const frozenAt = frozenKey ? allItems.findIndex((item) => item.key === frozenKey) : -1;
  const items = frozenAt > 0 ? allItems.slice(frozenAt) : allItems;
  const newCount = frozenAt > 0 ? frozenAt : 0;
  // Read by onScroll: the row that becomes the freeze point. Kept after each render.
  const newestKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    newestKey.current = items[0]?.key;
  });
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y; // 0 = the newest message (inverted list)
    if (y > 240) setFrozenKey((key) => key ?? newestKey.current ?? null);
    else if (y < 40) setFrozenKey(null);
  }, []);
  const jumpToNewest = useCallback(() => {
    setFrozenKey(null);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <Stack.Screen
        options={{
          title: session?.title ?? tr('session.title'),
          headerRight: () =>
            session && !session.noHistory ? (
              <Pressable
                hitSlop={12}
                accessibilityRole="button"
                onPress={() => router.push({ pathname: '/changes/[id]', params: { id } })}
              >
                <Text style={{ color: t.accent, fontSize: 16 }}>{session.source === 'antigravity' ? tr('changes.artifacts') : tr('changes.title')}</Text>
              </Pressable>
            ) : null,
        }}
      />
      {session ? (
        <View style={[styles.meta, { borderColor: t.line }]}>
          <Text style={[styles.metaText, { color: t.muted }]} numberOfLines={1}>
            {agentLabel(session, tr)}
            {session.project ? ` · ${session.project}` : ''} · {relativeTime(session.lastActivityAt, tr, now)}
          </Text>
          <StatusPill session={session} />
        </View>
      ) : null}
      {session?.noHistory ? (
        <Text style={[styles.center, { color: t.muted }]}>{tr('session.noHistory')}</Text>
      ) : !history ? (
        <View style={styles.centerBox}>
          {connection.status === 'online' ? <ActivityIndicator /> : <Text style={{ color: t.muted }}>{tr('session.waitingMac')}</Text>}
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          <MarkdownLinkContext.Provider value={openLink}>
            <FlatList
              ref={listRef}
              inverted
              data={items}
              keyExtractor={(item) => item.key}
              renderItem={({ item }) => <HistoryRow item={item} />}
              onScroll={onScroll}
              scrollEventThrottle={100}
              contentContainerStyle={{ paddingVertical: 12 }}
              onEndReached={onEndReached}
              onEndReachedThreshold={0.4}
              ListFooterComponent={
                history.hasMore ? (
                  <View style={styles.older}>
                    {loadingOlder ? (
                      <ActivityIndicator />
                    ) : (
                      <Text style={[styles.hint, { color: t.accent }]} onPress={onEndReached}>
                        {tr('session.loadOlder')}
                      </Text>
                    )}
                  </View>
                ) : (
                  <Text style={[styles.hint, { color: t.faint }]}>
                    {history.stable ? tr('session.start') : tr('session.showingRecent', { count: history.events.length })}
                  </Text>
                )
              }
            />
          </MarkdownLinkContext.Provider>
          {newCount > 0 ? (
            <Pressable onPress={jumpToNewest} accessibilityRole="button" style={[styles.newPill, { backgroundColor: t.accent }]}>
              <Text style={styles.newText}>{tr('session.newMessages', { count: newCount })}</Text>
            </Pressable>
          ) : null}
        </View>
      )}
      {session?.pending ? <PendingCard key={session.pending.id} session={session} pending={session.pending} /> : null}
      {session && !session.pending && session.status === 'waiting_answer' ? (
        <Text style={[styles.desktopOnly, { color: t.warn, backgroundColor: t.warnSoft }]}>
          {tr('session.desktopOnly')}
        </Text>
      ) : null}
      {session?.canSend ? (
        <Composer session={session} bottomInset={insets.bottom} />
      ) : (
        <View style={[styles.composer, { borderColor: t.line, backgroundColor: t.card, paddingBottom: 10 + insets.bottom }]}>
          <Text style={{ color: t.faint, fontSize: 13 }}>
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
  );
}

const styles = StyleSheet.create({
  newPill: { position: 'absolute', bottom: 12, alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, elevation: 3 },
  newText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  meta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  metaText: { flex: 1, fontSize: 12 },
  center: { textAlign: 'center', marginTop: 60, paddingHorizontal: 32 },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  hint: { textAlign: 'center', fontSize: 12, paddingVertical: 12 },
  older: { alignItems: 'center', paddingVertical: 12 },
  composer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingTop: 10 },
  desktopOnly: { marginHorizontal: 12, marginBottom: 8, borderRadius: 10, padding: 10, fontSize: 13, lineHeight: 19, overflow: 'hidden' },
});
