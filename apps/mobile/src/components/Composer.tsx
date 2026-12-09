import { MAX_MESSAGE_CHARS, type Session } from '@agent-relay/protocol';
import { ArrowUp, CornerDownRight, ListEnd, Square } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useKeyboardState } from 'react-native-keyboard-controller';
import { haptic } from '../haptics';
import { useT } from '../i18n';
import { newClientMsgId, useRelay } from '../relay/RelayProvider';
import { radius, space, type, useTheme } from '../theme';
import { ActionSheet } from './Sheet';
import { useToast } from './Toast';

/**
 * Message box for a session the phone can write to. One round button: Send (↑), or Stop (■) while
 * the agent works and the box is empty. While Claude works, a send queues after the turn; hold Send
 * to steer the current turn instead.
 */
export function Composer({ session, bottomInset }: { session: Session; bottomInset: number }) {
  const t = useTheme();
  const tr = useT();
  const toast = useToast();
  const { act, connection } = useRelay();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [modes, setModes] = useState(false);
  // With the keyboard up, the home-indicator inset is under the keyboard: drop it.
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  // Reused when retrying the same text, so the Mac never sends it twice.
  const clientMsgId = useRef(newClientMsgId());

  const running = session.status === 'running';
  const canSteer = session.source === 'orca' && running;
  // Orca: a soft stop (an urgent message). Antigravity: the same cancel as the app's stop button.
  const canStop = running && (session.source === 'orca' || session.source === 'antigravity');
  const hardStop = session.source === 'antigravity';
  const online = connection.status === 'online';
  const trimmed = text.trim();
  const agent = session.source === 'antigravity' ? 'Antigravity' : session.agent === 'claude' ? 'Claude' : session.agent;

  const stop = () => {
    const run = async () => {
      haptic.select();
      setStopping(true);
      const result = await act({ type: 'stop_session', sessionId: session.id });
      setStopping(false);
      if (result.ok) toast(hardStop ? tr('composer.stopped') : tr('composer.stopRequested'));
      else {
        haptic.error();
        toast(result.error ?? tr('composer.stopFailed'), 'error');
      }
    };
    if (Platform.OS === 'web') return void run();
    Alert.alert(tr('composer.stopTitle'), hardStop ? tr('composer.stopHard') : tr('composer.stopSoft'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('composer.stop'), style: 'destructive', onPress: () => void run() },
    ]);
  };

  const send = async (steer: boolean) => {
    if (!trimmed || busy) return;
    haptic.select();
    setBusy(true);
    setFailure(null);
    const result = await act({
      type: 'send_message',
      sessionId: session.id,
      text: trimmed,
      mode: canSteer && steer ? 'now' : 'queue',
      clientMsgId: clientMsgId.current,
    });
    setBusy(false);
    if (result.ok) {
      setText('');
      clientMsgId.current = newClientMsgId();
      if (result.detail === 'system') toast(tr('composer.sentSystem'));
      else if (canSteer && steer) toast(tr('composer.steered'));
      else if (running) toast(tr('composer.queued'));
    } else {
      haptic.error();
      setFailure(result.error ?? tr('composer.sendFailed'));
    }
  };

  const showStop = canStop && !trimmed;
  const disabled = showStop ? stopping : !trimmed || busy || !online;
  return (
    <View style={[styles.wrap, { paddingBottom: space.sm + (keyboardVisible ? 0 : bottomInset), backgroundColor: t.bg }]}>
      {failure ? (
        <Text style={[type.small, styles.failure, { color: t.bad }]} accessibilityRole="alert" numberOfLines={3}>
          {failure} · <Text style={{ fontWeight: '600' }} onPress={() => void send(false)}>{tr('common.retry')}</Text>
        </Text>
      ) : running && trimmed ? (
        <Text style={[type.meta, styles.hint, { color: t.muted }]}>{canSteer ? tr('composer.queueHint') : tr('composer.queueHintPlain')}</Text>
      ) : null}
      <View style={[styles.box, { backgroundColor: t.composer, borderColor: t.composerBorder }]}>
        <TextInput
          value={text}
          onChangeText={(value) => {
            setText(value);
            // Edited text is a new message, not a retry.
            if (failure) {
              setFailure(null);
              clientMsgId.current = newClientMsgId();
            }
          }}
          placeholder={online ? tr('composer.placeholder', { agent }) : tr('composer.offline')}
          placeholderTextColor={t.faint}
          multiline
          maxLength={MAX_MESSAGE_CHARS}
          style={[styles.input, { color: t.text }]}
          accessibilityLabel={tr('composer.input')}
        />
        <Pressable
          onPress={() => (showStop ? stop() : void send(false))}
          onLongPress={() => {
            if (!canSteer || !trimmed) return;
            haptic.press();
            setModes(true);
          }}
          disabled={disabled}
          hitSlop={4}
          style={[styles.button, { backgroundColor: showStop ? t.raised : t.primary, opacity: disabled ? 0.35 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel={showStop ? tr('composer.stop') : tr('composer.send')}
          accessibilityHint={canSteer && trimmed ? tr('composer.holdToSteer') : undefined}
        >
          {busy || stopping ? (
            <ActivityIndicator size="small" color={showStop ? t.text : t.onPrimary} />
          ) : showStop ? (
            <Square size={13} color={t.text} fill={t.text} />
          ) : (
            <ArrowUp size={19} color={t.onPrimary} strokeWidth={2.4} />
          )}
        </Pressable>
      </View>
      <ActionSheet
        visible={modes}
        onClose={() => setModes(false)}
        actions={[
          { icon: ListEnd, title: tr('composer.queue'), description: tr('composer.queueDescription'), onPress: () => void send(false) },
          { icon: CornerDownRight, title: tr('composer.steer'), description: tr('composer.steerDescription'), onPress: () => void send(true) },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: space.md, paddingTop: space.xs },
  hint: { paddingHorizontal: space.sm, paddingBottom: space.xs },
  failure: { paddingHorizontal: space.sm, paddingBottom: space.xs },
  box: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderWidth: 1,
    borderRadius: radius.floating,
    paddingLeft: space.lg,
    paddingRight: 5,
    paddingVertical: 5,
    gap: space.sm,
    borderCurve: 'continuous',
  },
  input: { flex: 1, fontSize: 16, lineHeight: 22, minHeight: 38, maxHeight: 158, paddingTop: Platform.OS === 'ios' ? 9 : 7, paddingBottom: Platform.OS === 'ios' ? 9 : 7 },
  button: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
});
