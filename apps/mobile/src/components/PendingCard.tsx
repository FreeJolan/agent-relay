import type { PendingInteraction, PendingQuestionItem, Session } from '@agent-relay/protocol';
import { Check, ClipboardList, MessageCircleQuestionMark, ShieldCheck } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { agentName } from '../format';
import { haptic } from '../haptics';
import { useT } from '../i18n';
import { useRelay } from '../relay/RelayProvider';
import { mono, radius, space, type, useTheme } from '../theme';
import { Markdown } from './Markdown';
import { Button } from './ui';

const OTHER = '__other__';

/** Choices for one question: option labels and/or the free-text sentinel. */
type Choice = { picked: string[]; other: string };

function answerText(q: PendingQuestionItem, choice: Choice | undefined): string {
  if (!choice) return '';
  const parts = choice.picked.filter((p) => p !== OTHER);
  if (choice.picked.includes(OTHER) && choice.other.trim()) parts.push(choice.other.trim());
  return q.multiSelect ? parts.join(', ') : (parts[0] ?? '');
}

function Option({ label, description, selected, multi, onPress }: { label: string; description?: string; selected: boolean; multi: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={multi ? 'checkbox' : 'radio'}
      accessibilityState={{ checked: selected }}
      style={({ pressed }) => [styles.option, { borderColor: selected ? t.accent : t.line, backgroundColor: selected ? t.accentSoft : pressed ? t.pressed : t.card }]}
    >
      <View style={[multi ? styles.box : styles.radio, { borderColor: selected ? t.accent : t.faint, backgroundColor: selected ? t.accent : 'transparent' }]}>
        {selected ? <Check size={12} color="#fff" strokeWidth={3} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[type.body, { color: t.text, fontWeight: '500' }]}>{label}</Text>
        {description ? <Text style={[type.small, { color: t.muted }]}>{description}</Text> : null}
      </View>
    </Pressable>
  );
}

/**
 * What the agent is waiting on, above the composer: questions (one at a time), a plan to approve,
 * or a tool to allow. Render it with `key={pending.id}` so a new interaction starts clean.
 */
export function PendingCard({ session, pending }: { session: Session; pending: PendingInteraction }) {
  const t = useTheme();
  const tr = useT();
  const { act } = useRelay();
  const { height } = useWindowDimensions();
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [step, setStep] = useState(0);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agent = agentName(session);

  const run = async (request: Parameters<typeof act>[0]) => {
    haptic.select();
    setBusy(true);
    setError(null);
    const result = await act(request);
    setBusy(false);
    if (!result.ok) {
      haptic.error();
      setError(result.error ?? tr('pending.failed'));
    }
    // On success the card goes away when the Mac withdraws the pending item.
  };

  if (pending.kind === 'question') {
    const questions = pending.questions;
    const q = questions[step]!;
    const answers = questions.map((item, i) => answerText(item, choices[i]));
    const complete = answers.every((a) => a.length > 0);
    const last = step === questions.length - 1;
    const pick = (value: string) => {
      haptic.select();
      setChoices((prev) => {
        const cur = prev[step] ?? { picked: [], other: '' };
        const has = cur.picked.includes(value);
        const picked = q.multiSelect ? (has ? cur.picked.filter((p) => p !== value) : [...cur.picked, value]) : has ? [] : [value];
        return { ...prev, [step]: { ...cur, picked } };
      });
      // A single choice moves on to the next question.
      if (!q.multiSelect && value !== OTHER && !last) setTimeout(() => setStep((s) => Math.min(s + 1, questions.length - 1)), 180);
    };
    const picked = choices[step]?.picked ?? [];
    return (
      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.line }]}>
        <View style={styles.head}>
          <MessageCircleQuestionMark size={17} color={t.attention} />
          <Text style={[type.small, { flex: 1, color: t.attention, fontWeight: '600' }]}>{tr('pending.asks', { agent })}</Text>
          {questions.length > 1 ? <Text style={[type.meta, { color: t.muted }]}>{tr('pending.step', { n: step + 1, total: questions.length })}</Text> : null}
        </View>
        {pending.heldForPhone ? <Text style={[type.small, { color: t.muted }]}>{tr('pending.heldForPhone')}</Text> : null}
        <ScrollView style={{ maxHeight: height * 0.42 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space.sm }}>
          {q.header ? <Text style={[type.meta, { color: t.muted }]}>{q.header}</Text> : null}
          <Text style={[type.chat, { color: t.text, fontWeight: '600' }]}>{q.question}</Text>
          {q.multiSelect ? <Text style={[type.small, { color: t.muted }]}>{tr('pending.multiSelect')}</Text> : null}
          {q.options.map((o) => (
            <Option key={o.label} label={o.label} {...(o.description ? { description: o.description } : {})} selected={picked.includes(o.label)} multi={q.multiSelect} onPress={() => pick(o.label)} />
          ))}
          <Option label={tr('pending.other')} selected={picked.includes(OTHER)} multi={q.multiSelect} onPress={() => pick(OTHER)} />
          {picked.includes(OTHER) ? (
            <TextInput
              value={choices[step]?.other ?? ''}
              onChangeText={(other) => setChoices((prev) => ({ ...prev, [step]: { picked: prev[step]?.picked ?? [OTHER], other } }))}
              placeholder={tr('pending.otherPlaceholder')}
              placeholderTextColor={t.faint}
              multiline
              autoFocus
              style={[styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.bg }]}
            />
          ) : null}
        </ScrollView>
        {error ? <Text style={[type.small, { color: t.bad }]}>{error}</Text> : null}
        <View style={styles.actions}>
          {step > 0 ? <Button title={tr('pending.previous')} kind="secondary" onPress={() => setStep((s) => s - 1)} /> : null}
          {last ? (
            <Button
              title={tr('pending.submit')}
              style={{ flex: 1 }}
              busy={busy}
              disabled={!complete}
              onPress={() =>
                void run({
                  type: 'answer',
                  sessionId: session.id,
                  pendingId: pending.id,
                  answers: Object.fromEntries(questions.map((item, i) => [item.question, answers[i]!])),
                })
              }
            />
          ) : (
            <Button title={tr('pending.next')} style={{ flex: 1 }} disabled={!answers[step]} onPress={() => setStep((s) => s + 1)} />
          )}
        </View>
      </View>
    );
  }

  const plan = pending.kind === 'plan';
  const endsTurn = pending.kind === 'permission' && pending.endsTurnOnDeny;
  const negative = endsTurn
    ? tr(rejecting ? 'pending.confirmStop' : 'pending.stopTurn')
    : rejecting ? tr('pending.confirmReject') : plan ? tr('pending.keepPlanning') : tr('pending.deny');
  const Icon = plan ? ClipboardList : ShieldCheck;
  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.line }]}>
      <View style={styles.head}>
        <Icon size={17} color={t.attention} />
        <Text style={[type.small, { flex: 1, color: t.attention, fontWeight: '600' }]}>
          {plan ? tr('pending.planTitle') : session.source === 'codex' ? tr('pending.codexCommand') : tr('pending.toolTitle', { tool: pending.toolName })}
        </Text>
      </View>
      <ScrollView style={[styles.body, { maxHeight: height * (rejecting ? 0.22 : 0.4), backgroundColor: t.bg, borderColor: t.line }]} nestedScrollEnabled>
        {plan ? (
          <Markdown text={pending.plan} size="body" />
        ) : (
          <Text selectable style={{ fontFamily: mono, fontSize: 13, lineHeight: 19, color: t.text }}>
            {pending.summary}
          </Text>
        )}
      </ScrollView>
      {rejecting && session.source !== 'codex' ? (
        <TextInput
          value={reason}
          onChangeText={setReason}
          placeholder={tr('pending.rejectPlaceholder')}
          placeholderTextColor={t.faint}
          multiline
          autoFocus
          style={[styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.bg }]}
        />
      ) : null}
      {error ? <Text style={[type.small, { color: t.bad }]}>{error}</Text> : null}
      <View style={styles.actions}>
        <Button
          title={negative}
          kind={rejecting ? 'destructive' : 'secondary'}
          busy={busy && rejecting}
          disabled={busy}
          onPress={() => {
            if (!rejecting) return setRejecting(true);
            void run({ type: 'decide', sessionId: session.id, pendingId: pending.id, allow: false, ...(reason.trim() ? { message: reason.trim() } : {}) });
          }}
        />
        <Button
          title={plan ? tr('pending.approvePlan') : tr(session.source === 'codex' ? 'pending.allowOnce' : 'pending.allow')}
          style={{ flex: 1 }}
          busy={busy && !rejecting}
          disabled={busy}
          onPress={() => void run({ type: 'decide', sessionId: session.id, pendingId: pending.id, allow: true })}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: space.md,
    marginBottom: space.sm,
    borderRadius: radius.floating - 4,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.lg,
    gap: space.md,
    borderCurve: 'continuous',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  option: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, borderWidth: 1, borderRadius: radius.control, padding: space.md, borderCurve: 'continuous' },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  box: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  input: { minHeight: 44, maxHeight: 120, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.control, padding: space.md, fontSize: 16 },
  body: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.control, padding: space.md },
  actions: { flexDirection: 'row', gap: space.sm },
});
