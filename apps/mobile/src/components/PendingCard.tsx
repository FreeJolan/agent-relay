import type { PendingInteraction, PendingQuestionItem, Session } from '@agent-relay/protocol';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useT } from '../i18n';
import { Markdown } from './Markdown';
import { useRelay } from '../relay/RelayProvider';
import { useTheme, type Theme } from '../theme';

const OTHER = '__other__';

function haptic(ok: boolean) {
  if (Platform.OS === 'web') return;
  void Haptics.notificationAsync(ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error);
}

function Chip({ label, description, selected, onPress, t }: { label: string; description?: string; selected: boolean; onPress: () => void; t: Theme }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={[styles.option, { borderColor: selected ? t.accent : t.line, backgroundColor: selected ? t.accentSoft : t.card }]}
    >
      <Text style={[styles.optionLabel, { color: selected ? t.accent : t.text }]}>{label}</Text>
      {description ? <Text style={[styles.optionDesc, { color: t.muted }]}>{description}</Text> : null}
    </Pressable>
  );
}

/** Choices for one question: option labels and/or the free-text sentinel. */
type Choice = { picked: string[]; other: string };

function answerText(q: PendingQuestionItem, choice: Choice | undefined): string {
  if (!choice) return '';
  const parts = choice.picked.filter((p) => p !== OTHER);
  if (choice.picked.includes(OTHER) && choice.other.trim()) parts.push(choice.other.trim());
  return q.multiSelect ? parts.join(', ') : (parts[0] ?? '');
}

/**
 * The thing the agent is waiting on, pinned above the composer. Render it with
 * `key={pending.id}`, so a new interaction starts with a clean form.
 */
export function PendingCard({ session, pending }: { session: Session; pending: PendingInteraction }) {
  const t = useTheme();
  const tr = useT();
  const { act } = useRelay();
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (request: Parameters<typeof act>[0]) => {
    setBusy(true);
    setError(null);
    const result = await act(request);
    setBusy(false);
    haptic(result.ok);
    if (!result.ok) setError(result.error ?? tr('pending.failed'));
    // On success the card disappears when the Mac withdraws the pending item.
  };

  if (pending.kind === 'question') {
    const answers = pending.questions.map((q, i) => answerText(q, choices[i]));
    const complete = answers.every((a) => a.length > 0);
    const toggle = (i: number, q: PendingQuestionItem, value: string) =>
      setChoices((prev) => {
        const cur = prev[i] ?? { picked: [], other: '' };
        const has = cur.picked.includes(value);
        const picked = q.multiSelect ? (has ? cur.picked.filter((p) => p !== value) : [...cur.picked, value]) : has ? [] : [value];
        return { ...prev, [i]: { ...cur, picked } };
      });
    return (
      <View style={[styles.card, { backgroundColor: t.warnSoft, borderColor: t.warn }]}>
        <Text style={[styles.kicker, { color: t.warn }]}>{tr('pending.question')}</Text>
        {pending.heldForPhone ? (
          <Text style={[styles.note, { color: t.muted }]}>{tr('pending.heldForPhone')}</Text>
        ) : null}
        <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
          {pending.questions.map((q, i) => (
            <View key={i} style={styles.question}>
              {q.header ? <Text style={[styles.header, { color: t.muted }]}>{q.header}</Text> : null}
              <Text style={[styles.questionText, { color: t.text }]}>{q.question}</Text>
              {q.multiSelect ? <Text style={[styles.note, { color: t.muted }]}>{tr('pending.multiSelect')}</Text> : null}
              <View style={styles.options}>
                {q.options.map((o) => (
                  <Chip
                    key={o.label}
                    t={t}
                    label={o.label}
                    {...(o.description ? { description: o.description } : {})}
                    selected={choices[i]?.picked.includes(o.label) ?? false}
                    onPress={() => toggle(i, q, o.label)}
                  />
                ))}
                <Chip t={t} label={tr('pending.other')} selected={choices[i]?.picked.includes(OTHER) ?? false} onPress={() => toggle(i, q, OTHER)} />
              </View>
              {choices[i]?.picked.includes(OTHER) ? (
                <TextInput
                  value={choices[i]?.other ?? ''}
                  onChangeText={(other) => setChoices((prev) => ({ ...prev, [i]: { picked: prev[i]?.picked ?? [OTHER], other } }))}
                  placeholder={tr('pending.otherPlaceholder')}
                  placeholderTextColor={t.faint}
                  multiline
                  style={[styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }]}
                />
              ) : null}
            </View>
          ))}
        </ScrollView>
        {error ? <Text style={[styles.error, { color: t.bad }]}>{error}</Text> : null}
        <Pressable
          disabled={!complete || busy}
          onPress={() =>
            void run({
              type: 'answer',
              sessionId: session.id,
              pendingId: pending.id,
              answers: Object.fromEntries(pending.questions.map((q, i) => [q.question, answers[i]!])),
            })
          }
          style={[styles.primary, { backgroundColor: t.accent, opacity: !complete || busy ? 0.5 : 1 }]}
          accessibilityRole="button"
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{tr('pending.submit')}</Text>}
        </Pressable>
      </View>
    );
  }

  const title = pending.kind === 'plan' ? tr('pending.planTitle') : tr('pending.toolTitle', { tool: pending.toolName });
  const body = pending.kind === 'plan' ? pending.plan : pending.summary;
  return (
    <View style={[styles.card, { backgroundColor: t.warnSoft, borderColor: t.warn }]}>
      <Text style={[styles.kicker, { color: t.warn }]}>{title}</Text>
      <ScrollView style={[styles.bodyBox, { backgroundColor: t.card, borderColor: t.line }]} nestedScrollEnabled>
        {pending.kind === 'plan' ? (
          <Markdown text={body} />
        ) : (
          <Text selectable style={[styles.mono, { color: t.text }]}>
            {body}
          </Text>
        )}
      </ScrollView>
      {rejecting ? (
        <TextInput
          value={reason}
          onChangeText={setReason}
          placeholder={tr('pending.rejectPlaceholder')}
          placeholderTextColor={t.faint}
          multiline
          autoFocus
          style={[styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }]}
        />
      ) : null}
      {error ? <Text style={[styles.error, { color: t.bad }]}>{error}</Text> : null}
      <View style={styles.row}>
        <Pressable
          disabled={busy}
          onPress={() => {
            if (!rejecting) return setRejecting(true);
            void run({ type: 'decide', sessionId: session.id, pendingId: pending.id, allow: false, ...(reason.trim() ? { message: reason.trim() } : {}) });
          }}
          style={[styles.secondary, { borderColor: t.bad, backgroundColor: t.card }]}
          accessibilityRole="button"
        >
          <Text style={{ color: t.bad, fontWeight: '600' }}>{rejecting ? tr('pending.confirmReject') : tr('pending.reject')}</Text>
        </Pressable>
        <Pressable
          disabled={busy}
          onPress={() => void run({ type: 'decide', sessionId: session.id, pendingId: pending.id, allow: true })}
          style={[styles.primary, styles.flex, { backgroundColor: t.accent, opacity: busy ? 0.5 : 1 }]}
          accessibilityRole="button"
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{pending.kind === 'plan' ? tr('pending.approvePlan') : tr('pending.allow')}</Text>}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 12, marginBottom: 8, borderRadius: 14, borderWidth: 1, padding: 12, gap: 8 },
  kicker: { fontSize: 14, fontWeight: '700' },
  note: { fontSize: 12, lineHeight: 17 },
  question: { gap: 6, marginBottom: 10 },
  header: { fontSize: 12, fontWeight: '600' },
  questionText: { fontSize: 16, fontWeight: '600', lineHeight: 22 },
  options: { gap: 6 },
  option: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9 },
  optionLabel: { fontSize: 15, fontWeight: '600' },
  optionDesc: { fontSize: 12, marginTop: 2, lineHeight: 17 },
  input: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: 10, fontSize: 15 },
  bodyBox: { maxHeight: 260, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: 10 },
  mono: { fontSize: 13, lineHeight: 19, fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) },
  error: { fontSize: 13 },
  row: { flexDirection: 'row', gap: 10 },
  flex: { flex: 1 },
  primary: { height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  secondary: { height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, borderWidth: 1 },
});
