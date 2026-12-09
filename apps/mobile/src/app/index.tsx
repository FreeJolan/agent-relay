import type { Session, SessionSource } from '@agent-relay/protocol';
import { Redirect, router } from 'expo-router';
import { Inbox, MailCheck, MailOpen, Search, Settings, SquarePen, WifiOff, X } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { MacProblems } from '../components/MacProblems';
import { SessionRow } from '../components/SessionRow';
import { ActionSheet } from '../components/Sheet';
import { useToast } from '../components/Toast';
import { UpdateBanner } from '../components/UpdateSection';
import { IconButton, NavBar, SectionHeader, StateView } from '../components/ui';
import { useT } from '../i18n';
import { useNow, useRelay, useSessions } from '../relay/RelayProvider';
import { nextOrder, toSections } from '../session-order';
import { radius, space, type, useTheme } from '../theme';

type Filter = 'all' | 'unread' | SessionSource;
const SOURCE_NAME: Record<SessionSource, string> = { orca: 'Orca', antigravity: 'Antigravity', codex: 'Codex' };

/** True when `version` (x.y.z) is at least `min`. */
function daemonAtLeast(version: string | undefined, min: string): boolean {
  if (!version) return false;
  const [a, b] = [version, min].map((v) => v.split('.').map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((a![i] ?? 0) !== (b![i] ?? 0)) return (a![i] ?? 0) > (b![i] ?? 0);
  return true;
}

export default function SessionsScreen() {
  const t = useTheme();
  const tr = useT();
  const { loaded, machine, connection, refresh, store, act, prime } = useRelay();
  const toast = useToast();
  const [actionsFor, setActionsFor] = useState<Session | null>(null);
  const openActions = useCallback((session: Session) => setActionsFor(session), []);
  // The phone's copy from last time shows on the conversation's first frame.
  const openSession = useCallback(
    (id: string) => {
      prime(id);
      router.push({ pathname: '/session/[id]', params: { id } });
    },
    [prime],
  );
  const sessions = useSessions();
  const now = useNow(30_000);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const insets = useSafeAreaInsets();
  // Ranks come from the full list, so filtering or searching never reshuffles the rows. They are
  // derived from the previous ranks whenever the list changes (state, not a ref, so render stays pure).
  const [order, setOrder] = useState(() => nextOrder(null, sessions));
  let ranks = order.ranks;
  if (order.sessions !== sessions) {
    const updated = nextOrder(order, sessions);
    setOrder(updated);
    ranks = updated.ranks;
  }

  // Filters only for the agent hosts that have sessions.
  const sources = useMemo(() => (['orca', 'antigravity', 'codex'] as const).filter((s) => sessions.some((x) => x.source === s)), [sessions]);
  const unreadCount = useMemo(() => sessions.filter((s) => s.unread).length, [sessions]);
  // Keep the Unread filter while it is selected, even once everything in it has been read.
  const filters: Filter[] = ['all', ...(unreadCount > 0 || filter === 'unread' ? (['unread'] as const) : []), ...(sources.length > 1 ? sources : [])];
  const sections = useMemo(() => {
    const q = search.trim().toLowerCase();
    const bySource = filter === 'all' ? sessions : filter === 'unread' ? sessions.filter((s) => s.unread) : sessions.filter((s) => s.source === filter);
    const matched = q ? bySource.filter((s) => `${s.title} ${s.project ?? ''} ${s.summary ?? ''}`.toLowerCase().includes(q)) : bySource;
    return toSections(matched, ranks, tr);
  }, [sessions, ranks, filter, search, tr]);

  if (!loaded) return <ActivityIndicator style={{ marginTop: 80 }} />;
  if (!machine) return <Redirect href="/pair" />;

  const onRefresh = () => {
    setRefreshing(true);
    refresh();
    setTimeout(() => setRefreshing(false), 800);
  };

  const hasSnapshot = store.rev >= 0;
  // Marking read / unread needs a 0.9 daemon (older ones don't know `mark_read`).
  const markable = daemonAtLeast(store.machine?.daemonVersion, '0.9.0');
  const markRead = (session: Session, read: boolean) =>
    void act({ type: 'mark_read', sessionId: session.id, read }).then((r) => {
      if (!r.ok) toast(r.error ?? tr('sessions.markFailed'), 'error');
    });
  const title = store.machine?.machineName ?? machine.machineName;
  const searching = search.trim().length > 0;

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <NavBar
        title={scrolled ? title : undefined}
        background={t.grouped}
        border={scrolled}
        left={null}
        right={[
          <IconButton key="new" icon={SquarePen} label={tr('nav.newTask')} onPress={() => router.push('/new')} />,
          <IconButton key="settings" icon={Settings} label={tr('nav.settings')} onPress={() => router.push('/settings')} />,
        ]}
      />
      <SectionList
        sections={sections}
        keyExtractor={(s) => s.id}
        renderItem={({ item, index, section }) => (
          <View
            style={[
              styles.cell,
              { backgroundColor: t.card },
              index === 0 && styles.first,
              index === section.data.length - 1 && styles.last,
            ]}
          >
            {index > 0 ? <View style={[styles.separator, { backgroundColor: t.line }]} /> : null}
            <SessionRow session={item as Session} now={now} onOpen={openSession} onLongPress={markable ? openActions : undefined} />
          </View>
        )}
        renderSectionHeader={({ section }) => <SectionHeader title={section.title} count={section.data.length} />}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 44)}
        scrollEventThrottle={64}
        contentContainerStyle={{ paddingBottom: space.xxl + insets.bottom }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.muted} />}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={{ gap: space.xs }}>
              <Text style={[type.pageTitle, { color: t.text }]} numberOfLines={1} accessibilityRole="header">
                {title}
              </Text>
              <ConnectionBanner />
            </View>
            <MacProblems />
            <UpdateBanner />
            <View style={[styles.search, { backgroundColor: t.card }]}>
              <Search size={16} color={t.muted} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder={tr('sessions.search')}
                placeholderTextColor={t.faint}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                style={[styles.searchInput, { color: t.text }]}
              />
              {searching ? (
                <Pressable onPress={() => setSearch('')} hitSlop={10} accessibilityRole="button" accessibilityLabel={tr('common.clear')}>
                  <X size={16} color={t.muted} />
                </Pressable>
              ) : null}
            </View>
            {filters.length > 1 ? (
              <View style={styles.filters}>
                {filters.map((key) => {
                  const active = key === filter;
                  return (
                    <Pressable
                      key={key}
                      onPress={() => setFilter(key)}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: active }}
                      style={[styles.chip, { backgroundColor: active ? t.primary : t.card }]}
                    >
                      <Text style={[type.small, { color: active ? t.onPrimary : t.secondary, fontWeight: active ? '600' : '400' }]}>
                        {key === 'all' ? tr('sessions.filter.all') : key === 'unread' ? tr('sessions.filter.unread', { count: unreadCount }) : SOURCE_NAME[key]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          filter === 'unread' && !searching && hasSnapshot ? (
            <StateView icon={MailCheck} title={tr('sessions.allRead')} />
          ) : hasSnapshot ? (
            <StateView
              icon={searching ? Search : Inbox}
              title={searching ? tr('sessions.noMatches') : tr('sessions.empty')}
              body={searching ? undefined : tr('sessions.emptyBody')}
            />
          ) : connection.status === 'online' || connection.status === 'connecting' ? (
            <StateView loading />
          ) : (
            <StateView icon={WifiOff} title={tr('sessions.offlineTitle')} body={tr('sessions.offline')} />
          )
        }
      />
      <ActionSheet
        visible={actionsFor !== null}
        onClose={() => setActionsFor(null)}
        title={actionsFor?.title}
        actions={
          actionsFor
            ? [
                actionsFor.unread
                  ? { title: tr('sessions.markRead'), icon: MailCheck, onPress: () => markRead(actionsFor, true) }
                  : { title: tr('sessions.markUnread'), icon: MailOpen, onPress: () => markRead(actionsFor, false) },
              ]
            : []
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: space.xs, gap: space.md },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.control, paddingHorizontal: space.md, height: 40 },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 0 },
  filters: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: radius.pill },
  cell: { marginHorizontal: space.lg, overflow: 'hidden' },
  first: { borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card },
  last: { borderBottomLeftRadius: radius.card, borderBottomRightRadius: radius.card },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 44 },
});
