import type { Session } from '@agent-relay/protocol';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { agentLabel, relativeTime, statusColors, statusLabel } from '../format';
import { useT } from '../i18n';
import { plainPreview } from '../markdown-parse';
import { useTheme } from '../theme';

export const StatusPill = memo(function StatusPill({ session }: { session: Session }) {
  const t = useTheme();
  const tr = useT();
  const { fg, bg } = statusColors(session.status, t);
  return (
    <View style={[styles.pill, { backgroundColor: bg }]}>
      <Text style={[styles.pillText, { color: fg }]}>{statusLabel(session.status, tr)}</Text>
    </View>
  );
});

export const SessionRow = memo(function SessionRow({ session, now }: { session: Session; now: number }) {
  const t = useTheme();
  const tr = useT();
  return (
    <Pressable
        onPress={() => router.push({ pathname: '/session/[id]', params: { id: session.id } })}
        style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.code : t.card, borderColor: t.line }]}
        accessibilityRole="button"
        accessibilityLabel={tr('sessionRow.a11y', { title: session.title, status: statusLabel(session.status, tr) })}
      >
        <View style={styles.top}>
          <Text style={[styles.agent, { color: t.muted }]} numberOfLines={1}>
            {agentLabel(session, tr)}
            {session.project ? ` · ${session.project}` : ''}
          </Text>
          <Text style={[styles.time, { color: t.faint }]}>{relativeTime(session.lastActivityAt, tr, now)}</Text>
        </View>
        <View style={styles.titleLine}>
          <Text style={[styles.title, { color: t.text }]} numberOfLines={1}>
            {session.title}
          </Text>
          {session.status !== 'idle' ? <StatusPill session={session} /> : null}
        </View>
        {session.pending ? (
          <Text style={[styles.summary, { color: t.warn }]} numberOfLines={2}>
            {session.pending.kind === 'question'
              ? tr('sessionRow.question', { questions: session.pending.questions.map((q) => q.question).join(' / ') })
              : session.pending.kind === 'plan'
                ? tr('sessionRow.plan')
                : tr('sessionRow.tool', { tool: session.pending.toolName, summary: session.pending.summary })}
          </Text>
        ) : session.summary ? (
          <Text style={[styles.summary, { color: t.muted }]} numberOfLines={2}>
            {plainPreview(session.summary, tr)}
          </Text>
        ) : null}
      </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  top: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  agent: { fontSize: 12, flexShrink: 1 },
  time: { fontSize: 12 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  summary: { fontSize: 14, lineHeight: 20 },
  pill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  pillText: { fontSize: 12, fontWeight: '600' },
});
