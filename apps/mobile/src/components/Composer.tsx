import { MAX_MESSAGE_CHARS, type Session } from '@agent-relay/protocol';
import * as Haptics from 'expo-haptics';
import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useKeyboardState } from 'react-native-keyboard-controller';
import { useT } from '../i18n';
import { newClientMsgId, useRelay } from '../relay/RelayProvider';
import { useTheme } from '../theme';

/** Message box for a session the phone can write to. */
export function Composer({ session, bottomInset }: { session: Session; bottomInset: number }) {
  const t = useTheme();
  const tr = useT();
  const { act, connection } = useRelay();
  const [text, setText] = useState('');
  const [steer, setSteer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; retry?: boolean } | null>(null);
  // With the keyboard up, the home-indicator inset is under the keyboard: drop it.
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  // Reused when retrying the same text, so the Mac never sends it twice.
  const clientMsgId = useRef(newClientMsgId());

  const canSteer = session.source === 'orca' && session.status === 'running';
  // Orca: a soft stop (an urgent message). Antigravity: the same cancel as the app's stop button.
  const canStop = session.status === 'running' && (session.source === 'orca' || session.source === 'antigravity');
  const hardStop = session.source === 'antigravity';
  const [stopping, setStopping] = useState(false);

  const stop = () => {
    const run = async () => {
      setStopping(true);
      const result = await act({ type: 'stop_session', sessionId: session.id });
      setStopping(false);
      setNotice(
        result.ok
          ? { ok: true, text: hardStop ? tr('composer.stopped') : tr('composer.stopRequested') }
          : { ok: false, text: result.error ?? tr('composer.stopFailed') },
      );
    };
    if (Platform.OS === 'web') return void run();
    const detail = hardStop ? tr('composer.stopHard') : tr('composer.stopSoft');
    Alert.alert(tr('composer.stopTitle'), detail, [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('composer.stop'), style: 'destructive', onPress: () => void run() },
    ]);
  };
  const online = connection.status === 'online';
  const trimmed = text.trim();

  const send = async () => {
    if (!trimmed || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await act({
      type: 'send_message',
      sessionId: session.id,
      text: trimmed,
      mode: canSteer && steer ? 'now' : 'queue',
      clientMsgId: clientMsgId.current,
    });
    setBusy(false);
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(result.ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error);
    }
    if (result.ok) {
      setText('');
      setSteer(false);
      clientMsgId.current = newClientMsgId();
      setNotice({
        ok: true,
        text:
          result.detail === 'system'
            ? tr('composer.sentSystem')
            : canSteer && steer
              ? tr('composer.steered')
              : session.status === 'running'
                ? tr('composer.queued')
                : tr('composer.sent'),
      });
    } else {
      setNotice({ ok: false, text: result.error ?? tr('composer.sendFailed'), retry: true });
    }
  };

  return (
    <View style={[styles.wrap, { borderColor: t.line, backgroundColor: t.card, paddingBottom: 8 + (keyboardVisible ? 0 : bottomInset) }]}>
      {notice ? (
        <Text style={[styles.notice, { color: notice.ok ? t.ok : t.bad }]} numberOfLines={3}>
          {notice.text}
        </Text>
      ) : null}
      {canStop ? (
        <View style={styles.modes}>
          <Pressable
            onPress={stop}
            disabled={stopping}
            accessibilityRole="button"
            style={[styles.mode, { borderColor: t.bad, opacity: stopping ? 0.5 : 1 }]}
          >
            <Text style={{ fontSize: 12, color: t.bad, fontWeight: '600' }}>{stopping ? tr('composer.stopping') : tr('composer.stopButton')}</Text>
          </Pressable>
          {(canSteer
            ? [
                { key: false, label: tr('composer.queue') },
                { key: true, label: tr('composer.steer') },
              ]
            : []
          ).map((m) => (
            <Pressable
              key={String(m.key)}
              onPress={() => setSteer(m.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: steer === m.key }}
              style={[styles.mode, { backgroundColor: steer === m.key ? t.accentSoft : 'transparent', borderColor: steer === m.key ? t.accent : t.line }]}
            >
              <Text style={{ fontSize: 12, color: steer === m.key ? t.accent : t.muted }}>{m.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={styles.row}>
        <TextInput
          value={text}
          onChangeText={(value) => {
            setText(value);
            if (notice?.ok) setNotice(null);
            // Edited text is a new message, not a retry.
            if (notice && !notice.ok) clientMsgId.current = newClientMsgId();
          }}
          placeholder={online ? tr('composer.placeholder', { agent: session.source === 'orca' ? 'Claude' : 'Antigravity' }) : tr('composer.offline')}
          placeholderTextColor={t.faint}
          multiline
          maxLength={MAX_MESSAGE_CHARS}
          style={[styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.bg }]}
          accessibilityLabel={tr('composer.input')}
        />
        <Pressable
          onPress={() => void send()}
          disabled={!trimmed || busy || !online}
          style={[styles.send, { backgroundColor: t.accent, opacity: !trimmed || busy || !online ? 0.4 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel={notice?.retry ? tr('composer.retrySend') : tr('composer.send')}
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.sendText}>{notice?.retry ? tr('common.retry') : tr('composer.send')}</Text>}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingTop: 8, gap: 6 },
  notice: { fontSize: 12, lineHeight: 17 },
  modes: { flexDirection: 'row', gap: 6 },
  mode: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, minHeight: 40, maxHeight: 140, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, fontSize: 15 },
  send: { height: 40, minWidth: 60, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  sendText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
