import type { SessionSource } from '@agent-relay/protocol';
import { Link, Redirect, Stack } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { MacProblems } from '../components/MacProblems';
import { SessionRow } from '../components/SessionRow';
import { UpdateBanner } from '../components/UpdateSection';
import { useT } from '../i18n';
import { useNow, useRelay, useSessions } from '../relay/RelayProvider';
import { nextOrder, toSections } from '../session-order';
import { useTheme } from '../theme';

type Filter = 'all' | SessionSource;
const FILTERS: Filter[] = ['all', 'orca', 'antigravity', 'codex'];
const SOURCE_NAME: Record<SessionSource, string> = { orca: 'Orca', antigravity: 'Antigravity', codex: 'Codex' };

export default function SessionsScreen() {
  const t = useTheme();
  const tr = useT();
  const { loaded, machine, connection, refresh, store } = useRelay();
  const sessions = useSessions();
  const now = useNow(30_000);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  // Ranks come from the full list, so filtering or searching never reshuffles the rows. They are
  // derived from the previous ranks whenever the list changes (state, not a ref, so render stays pure).
  const [order, setOrder] = useState(() => nextOrder(null, sessions));
  let ranks = order.ranks;
  if (order.sessions !== sessions) {
    const updated = nextOrder(order, sessions);
    setOrder(updated);
    ranks = updated.ranks;
  }

  const sections = useMemo(() => {
    const q = search.trim().toLowerCase();
    const bySource = filter === 'all' ? sessions : sessions.filter((s) => s.source === filter);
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

  return (
    <>
      <Stack.Screen
        options={{
          title: store.machine?.machineName ?? machine.machineName,
          headerRight: () => (
            <View style={{ flexDirection: 'row', gap: 18 }}>
              <Link href="/new" asChild>
                <Pressable accessibilityRole="button" accessibilityLabel={tr('nav.newTask')} hitSlop={12}>
                  <Text style={{ color: t.accent, fontSize: 16, fontWeight: '600' }}>{tr('sessions.new')}</Text>
                </Pressable>
              </Link>
              <Link href="/settings" asChild>
                <Pressable accessibilityRole="button" accessibilityLabel={tr('nav.settings')} hitSlop={12}>
                  <Text style={{ color: t.accent, fontSize: 16 }}>{tr('nav.settings')}</Text>
                </Pressable>
              </Link>
            </View>
          ),
        }}
      />
      <SectionList
        sections={sections}
        keyExtractor={(s) => s.id}
        renderItem={({ item }) => <SessionRow session={item} now={now} />}
        renderSectionHeader={({ section }) => (
          <Text style={[styles.section, { color: t.muted }]}>
            {section.title} · {section.data.length}
          </Text>
        )}
        stickySectionHeadersEnabled={false}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={
          <View style={styles.header}>
            <ConnectionBanner />
            <MacProblems />
            <UpdateBanner />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder={tr('sessions.search')}
              placeholderTextColor={t.faint}
              clearButtonMode="while-editing"
              autoCapitalize="none"
              style={[styles.search, { color: t.text, backgroundColor: t.card, borderColor: t.line }]}
            />
            <View style={styles.filters}>
              {FILTERS.map((key) => {
                const active = key === filter;
                return (
                  <Pressable
                    key={key}
                    onPress={() => setFilter(key)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[styles.chip, { backgroundColor: active ? t.accent : t.card, borderColor: active ? t.accent : t.line }]}
                  >
                    <Text style={{ color: active ? '#fff' : t.text, fontSize: 13 }}>{key === 'all' ? tr('sessions.filter.all') : SOURCE_NAME[key]}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            {hasSnapshot ? (
              <Text style={{ color: t.muted }}>{search.trim() ? tr('sessions.noMatches') : tr('sessions.empty')}</Text>
            ) : connection.status === 'online' || connection.status === 'connecting' ? (
              <ActivityIndicator />
            ) : (
              <Text style={{ color: t.muted, textAlign: 'center' }}>{tr('sessions.offline')}</Text>
            )}
          </View>
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4, gap: 10 },
  filters: { flexDirection: 'row', gap: 8 },
  search: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 15 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  section: { fontSize: 13, fontWeight: '600', paddingHorizontal: 20, paddingTop: 14, paddingBottom: 6 },
  empty: { alignItems: 'center', paddingTop: 60, paddingHorizontal: 32 },
});
