import type { HealthCheck, HealthGroup } from '@agent-relay/protocol';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { relativeTime } from '../format';
import { fixText, groupTitle, macProblems } from '../health-text';
import { useT } from '../i18n';
import { useMacHealth, useNow, useRelay } from '../relay/RelayProvider';
import { CircleCheck, CircleMinus, CircleX, TriangleExclamationPoint } from 'lucide-react-native';
import { NavBar } from '../components/ui';
import { useTheme } from '../theme';

const ORDER: HealthGroup[] = ['mac', 'network', 'orca', 'antigravity', 'codex'];

function Mark({ level }: { level: HealthCheck['level'] }) {
  const t = useTheme();
  switch (level) {
    case 'ok':
      return <CircleCheck size={17} color={t.ok} strokeWidth={2.2} />;
    case 'warn':
      return <TriangleExclamationPoint size={17} color={t.warn} strokeWidth={2.2} />;
    case 'fail':
      return <CircleX size={17} color={t.bad} strokeWidth={2.2} />;
    default:
      return <CircleMinus size={17} color={t.faint} strokeWidth={2.2} />;
  }
}

function CheckRow({ check, last }: { check: HealthCheck; last: boolean }) {
  const t = useTheme();
  const tr = useT();
  return (
    <View style={[styles.row, { borderColor: t.line, borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth }]}>
      <View style={styles.mark}>
        <Mark level={check.level} />
      </View>
      <View style={styles.rowBody}>
        <Text style={[styles.label, { color: check.level === 'skip' ? t.muted : t.text }]}>{check.label}</Text>
        {check.detail ? <Text style={[styles.detail, { color: t.muted }]}>{check.detail}</Text> : null}
        {check.fix && check.level !== 'ok' && check.level !== 'skip' ? (
          <Text selectable style={[styles.fix, { color: t.text, backgroundColor: t.code }]}>
            {fixText(check.fix, tr)}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** The Mac's self-check (`agent-relay doctor`), as the daemon last ran it, with a button to run it again. */
export default function HealthScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const tr = useT();
  const { query } = useRelay();
  const { errors, health } = useMacHealth();
  const now = useNow(10_000);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

  // The last result (the Mac checks again first if it is old); the reply lands in the store.
  useEffect(() => {
    let alive = true;
    query({ type: 'health' })
      .catch((err: unknown) => alive && setFailure(describe(err)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [query]);

  const recheck = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    try {
      await query({ type: 'health', refresh: true });
    } catch (err) {
      setFailure(describe(err));
    } finally {
      setBusy(false);
    }
  }, [query]);

  const problems = macProblems(errors, health?.checks, tr);
  const summary = !health
    ? loading || busy
      ? tr('health.checking')
      : tr('health.noResult')
    : problems.length
      ? tr('health.problems', { count: problems.length })
      : tr('health.allGood');

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <NavBar title={tr('nav.health')} background={t.grouped} />
      <ScrollView
        contentContainerStyle={[styles.page, { paddingBottom: 40 + insets.bottom }]}
        refreshControl={<RefreshControl refreshing={false} onRefresh={() => void recheck()} />}
      >
        <View style={[styles.summary, { backgroundColor: t.card }]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.summaryText, { color: problems.length ? (problems.some((p) => p.severe) ? t.bad : t.warn) : t.text }]}>{summary}</Text>
            {health ? <Text style={[styles.detail, { color: t.muted }]}>{tr('health.checkedAt', { time: relativeTime(health.checkedAt, tr, now) })}</Text> : null}
          </View>
          <Pressable
            onPress={() => void recheck()}
            disabled={busy}
            accessibilityRole="button"
            style={[styles.button, { backgroundColor: t.raised, opacity: busy ? 0.6 : 1 }]}
          >
            {busy ? <ActivityIndicator /> : <Text style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>{tr('health.recheck')}</Text>}
          </Pressable>
        </View>
        {failure ? <Text style={[styles.detail, { color: t.bad, marginHorizontal: 4 }]}>{failure}</Text> : null}

        {errors.length ? (
          <>
            <Text style={[styles.section, { color: t.muted }]}>{tr('health.readErrors')}</Text>
            <View style={[styles.card, { backgroundColor: t.card }]}>
              {errors.map((e, i) => (
                <CheckRow
                  key={e.source}
                  last={i === errors.length - 1}
                  check={{ id: `error.${e.source}`, group: e.source, label: tr('health.sourceSessions', { source: groupTitle(e.source, tr) }), level: 'fail', detail: e.message }}
                />
              ))}
            </View>
          </>
        ) : null}

        {ORDER.map((group) => {
          const checks = health?.checks.filter((c) => c.group === group) ?? [];
          if (!checks.length) return null;
          return (
            <View key={group}>
              <Text style={[styles.section, { color: t.muted }]}>{groupTitle(group, tr)}</Text>
              <View style={[styles.card, { backgroundColor: t.card }]}>
                {checks.map((check, i) => (
                  <CheckRow key={check.id} check={check} last={i === checks.length - 1} />
                ))}
              </View>
            </View>
          );
        })}

        <Text style={[styles.note, { color: t.faint }]}>{tr('health.note')}</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 8, gap: 8, paddingBottom: 40 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 16, borderCurve: 'continuous' },
  summaryText: { fontSize: 17, fontWeight: '600' },
  button: { minWidth: 92, height: 38, paddingHorizontal: 14, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  section: { fontSize: 13, fontWeight: '600', marginTop: 12, marginBottom: 6, marginLeft: 4 },
  card: { borderRadius: 16, overflow: 'hidden', borderCurve: 'continuous' },
  row: { flexDirection: 'row', gap: 10, paddingHorizontal: 14, paddingVertical: 11 },
  mark: { width: 20, paddingTop: 1 },
  rowBody: { flex: 1, gap: 3 },
  label: { fontSize: 15 },
  detail: { fontSize: 13, lineHeight: 18 },
  fix: { fontSize: 12, lineHeight: 17, marginTop: 4, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, overflow: 'hidden' },
  note: { fontSize: 12, lineHeight: 17, marginTop: 16, marginHorizontal: 4 },
});
