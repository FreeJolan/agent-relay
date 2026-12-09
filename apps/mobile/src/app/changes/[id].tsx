import type { SessionChanges } from '@agent-relay/protocol';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { relativeTime } from '../../format';
import { useT, type MessageKey } from '../../i18n';
import { useRelay, useSession } from '../../relay/RelayProvider';
import { NavBar } from '../../components/ui';
import { useTheme } from '../../theme';

const STATUS: Record<string, MessageKey> = {
  modified: 'changes.status.modified',
  added: 'changes.status.added',
  deleted: 'changes.status.deleted',
  renamed: 'changes.status.renamed',
  untracked: 'changes.status.untracked',
  other: 'changes.status.other',
};

export default function ChangesScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const tr = useT();
  const { id } = useLocalSearchParams<{ id: string }>();
  const session = useSession(id);
  const { query } = useRelay();
  const [changes, setChanges] = useState<SessionChanges | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetchChanges = useCallback(
    () => query({ type: 'session_changes', sessionId: id }).then((m) => (m.type === 'changes' ? m.changes : null)),
    [id, query],
  );

  useEffect(() => {
    let alive = true;
    fetchChanges()
      .then((c) => alive && c && setChanges(c))
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [fetchChanges]);

  const refresh = () => {
    setRefreshing(true);
    setError(null);
    fetchChanges()
      .then((c) => c && setChanges(c))
      .catch((err: Error) => setError(err.message))
      .finally(() => setRefreshing(false));
  };

  const open = (path: string) => router.push({ pathname: '/file', params: { id, path } });
  const statusText = (status: string) => {
    const key = STATUS[status];
    return key ? tr(key) : status;
  };
  const isAntigravity = id.startsWith('antigravity:');

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <NavBar title={isAntigravity ? tr('changes.artifacts') : tr('changes.title')} subtitle={session?.title} background={t.grouped} />
      <ScrollView
        contentContainerStyle={[styles.page, { paddingBottom: 40 + insets.bottom }]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} />
        }
      >
        {error ? <Text style={{ color: t.bad }}>{error}</Text> : null}
        {!changes && !error ? <ActivityIndicator style={{ marginTop: 40 }} /> : null}
        {changes?.kind === 'none' ? <Text style={[styles.empty, { color: t.muted }]}>{changes.reason}</Text> : null}

        {changes?.kind === 'git' ? (
          <>
            <Text style={[styles.meta, { color: t.muted }]} numberOfLines={2}>
              {changes.branch ? `${tr('changes.branch', { branch: changes.branch })} · ` : ''}
              {changes.root}
            </Text>
            <Text style={[styles.section, { color: t.muted }]}>
              {tr('changes.uncommitted')} · {changes.files.length}
              {changes.truncated ? '+' : ''}
            </Text>
            {changes.files.length === 0 ? (
              <Text style={[styles.empty, { color: t.muted }]}>{tr('changes.clean')}</Text>
            ) : (
              <View style={[styles.card, { backgroundColor: t.card }]}>
                {changes.files.map((f) => (
                <Pressable key={f.path} onPress={() => open(f.path)} style={[styles.row, { borderColor: t.line }]}>
                  <Text style={[styles.badge, { color: f.status === 'deleted' ? t.bad : f.status === 'modified' ? t.warn : t.ok }]}>
                    {statusText(f.status)}
                  </Text>
                  <Text style={[styles.path, { color: t.text }]} numberOfLines={2}>
                    {f.path}
                  </Text>
                  <Text style={styles.counts}>
                    {f.added !== undefined ? <Text style={{ color: t.ok }}>+{f.added} </Text> : null}
                    {f.removed !== undefined ? <Text style={{ color: t.bad }}>-{f.removed}</Text> : null}
                  </Text>
                </Pressable>
                ))}
              </View>
            )}
            {changes.commits.length ? (
              <>
                <Text style={[styles.section, { color: t.muted }]}>{tr('changes.recentCommits')}</Text>
                <View style={[styles.card, { backgroundColor: t.card }]}>
                  {changes.commits.map((c) => (
                    <View key={c.hash} style={[styles.row, { borderColor: t.line }]}>
                      <Text style={[styles.hash, { color: t.faint }]}>{c.hash}</Text>
                      <Text style={[styles.path, { color: t.text }]} numberOfLines={2}>
                        {c.subject}
                      </Text>
                      <Text style={[styles.counts, { color: t.faint }]}>{relativeTime(c.ts, tr)}</Text>
                    </View>
                  ))}
                </View>
              </>
            ) : null}
          </>
        ) : null}

        {changes?.kind === 'artifacts' ? (
          <View style={[styles.card, { backgroundColor: t.card }]}>
            {changes.files.map((f) => (
              <Pressable key={f.path} onPress={() => open(f.path)} style={[styles.row, { borderColor: t.line }]}>
                <Text style={[styles.badge, { color: t.accent }]}>
                  {!/\.(png|jpe?g|webp)$/i.test(f.path)
                    ? tr('changes.kind.document')
                    : f.path.includes('screenshots/')
                      ? tr('changes.kind.screenshot')
                      : tr('changes.kind.image')}
                </Text>
                <Text style={[styles.path, { color: t.text }]} numberOfLines={2}>
                  {f.path.split('/').pop()}
                </Text>
                <Text style={[styles.counts, { color: t.faint }]}>{relativeTime(f.mtime, tr)}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 4, gap: 8, paddingBottom: 40 },
  sub: { fontSize: 13 },
  meta: { fontSize: 12 },
  section: { fontSize: 13, fontWeight: '600', marginTop: 12, marginLeft: 4 },
  empty: { textAlign: 'center', marginTop: 30 },
  card: { borderRadius: 16, overflow: 'hidden', borderCurve: 'continuous' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  badge: { fontSize: 12, fontWeight: '700', minWidth: 40 },
  path: { flex: 1, fontSize: 14 },
  counts: { fontSize: 12 },
  hash: { fontSize: 12, fontFamily: 'monospace', minWidth: 60 },
});
