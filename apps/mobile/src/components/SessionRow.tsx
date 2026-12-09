import type { Session } from '@agent-relay/protocol';
import { CircleX, MessageCircleQuestionMark, Orbit, Sparkle, SquareTerminal, Terminal } from 'lucide-react-native';
import { memo } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { agentName, relativeTime, statusLabel } from '../format';
import { useT } from '../i18n';
import { plainPreview } from '../markdown-parse';
import { space, type, useTheme, type Theme } from '../theme';

const needsYou = (s: Session) => Boolean(s.pending) || s.status === 'waiting_answer' || s.status === 'needs_approval' || s.status === 'waiting_desktop';

function statusColor(session: Session, t: Theme): string {
  if (needsYou(session)) return t.attention;
  if (session.status === 'running') return t.warn;
  if (session.status === 'error') return t.bad;
  return t.ok;
}

/** 8 pt dot in the session's status colour (titles, headers). */
export function StatusDot({ session }: { session: Session }) {
  const t = useTheme();
  return <View style={[styles.dot, { backgroundColor: session.status === 'idle' ? t.faint : statusColor(session, t) }]} />;
}

/**
 * The status column of a row: spinner while working, a question mark when it needs you, a blue dot
 * when something in it is unread.
 */
function StatusGlyph({ session }: { session: Session }) {
  const t = useTheme();
  if (needsYou(session)) return <MessageCircleQuestionMark size={16} color={t.attention} strokeWidth={2.2} />;
  if (session.status === 'running') return <ActivityIndicator size="small" color={t.warn} style={{ transform: [{ scale: 0.8 }] }} />;
  if (session.status === 'error') return <CircleX size={15} color={t.bad} strokeWidth={2.2} />;
  if (session.unread) return <View style={[styles.unreadDot, { backgroundColor: t.accent }]} />;
  return <View style={[styles.dot, { backgroundColor: t.faint, opacity: 0.6 }]} />;
}

/** A small mark per agent host (not the vendors' logos). */
export function AgentMark({ session, size = 13, color }: { session: Session; size?: number; color: string }) {
  const Icon = session.source === 'antigravity' ? Orbit : session.source === 'codex' ? Terminal : session.surface === 'terminal' ? SquareTerminal : Sparkle;
  return <Icon size={size} color={color} strokeWidth={2} />;
}

export const SessionRow = memo(function SessionRow({
  session,
  now,
  onOpen,
  onLongPress,
}: {
  session: Session;
  now: number;
  /** Opens the session (stable: rows are memoized). */
  onOpen: (sessionId: string) => void;
  /** Row actions (mark read / unread). */
  onLongPress?: (session: Session) => void;
}) {
  const t = useTheme();
  const tr = useT();
  const pending = session.pending;
  const prefix = needsYou(session) ? tr('sessionRow.needsYou') : session.status === 'error' ? tr('status.error') : null;
  const preview = pending
    ? pending.kind === 'question'
      ? pending.questions.map((q) => q.question).join(' / ')
      : pending.kind === 'plan'
        ? tr('sessionRow.plan')
        : tr('sessionRow.tool', { tool: pending.toolName, summary: pending.summary })
    : session.summary
      ? plainPreview(session.summary, tr)
      : '';
  const where = [agentName(session), session.project].filter(Boolean).join(' · ');
  return (
    <Pressable
      onPress={() => onOpen(session.id)}
      onLongPress={onLongPress ? () => onLongPress(session) : undefined}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.pressed }]}
      accessibilityRole="button"
      accessibilityLabel={
        tr('sessionRow.a11y', { title: session.title, status: statusLabel(session.status, tr) }) + (session.unread ? `, ${tr('sessionRow.unread')}` : '')
      }
    >
      <View style={styles.status}>
        <StatusGlyph session={session} />
      </View>
      <View style={styles.main}>
        <View style={styles.titleLine}>
          <Text style={[type.rowTitle, { color: t.text, flex: 1 }, session.unread && styles.unreadTitle]} numberOfLines={1}>
            {session.title}
          </Text>
          <Text style={[type.meta, { color: session.unread ? t.accent : t.muted }]}>{relativeTime(session.lastActivityAt, tr, now)}</Text>
        </View>
        {preview || prefix ? (
          <Text style={[type.rowSubtitle, { color: t.secondary }]} numberOfLines={2}>
            {prefix ? <Text style={{ color: needsYou(session) ? t.attention : t.bad, fontWeight: '600' }}>{`${prefix}  `}</Text> : null}
            {preview}
          </Text>
        ) : null}
        <View style={styles.footer}>
          <AgentMark session={session} color={t.muted} size={12} />
          <Text style={[type.meta, { color: t.muted, flex: 1 }]} numberOfLines={1}>
            {where}
          </Text>
        </View>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', paddingLeft: space.md, paddingRight: space.lg, paddingTop: 10, paddingBottom: 11 },
  status: { width: 24, height: 20, alignItems: 'center', justifyContent: 'center', marginRight: space.sm },
  main: { flex: 1, gap: 3 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  unreadDot: { width: 10, height: 10, borderRadius: 5 },
  unreadTitle: { fontWeight: '700' },
});
