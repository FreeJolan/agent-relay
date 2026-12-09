import { PairingError } from '@agent-relay/client';
import { OFFER_PREFIX } from '@agent-relay/crypto';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT, type T } from '../i18n';
import { useRelay } from '../relay/RelayProvider';
import { Camera, ClipboardPaste } from 'lucide-react-native';
import { NavBar } from '../components/ui';
import { useTheme } from '../theme';

/** Why pairing failed, in the user's language (the Mac's own text is already in it). */
function errorText(err: Error, t: T): string {
  if (!(err instanceof PairingError)) return err.message;
  if (err.code === 'relay_error' || err.code === 'mac_refused') return String(err.params.message ?? err.message);
  return t(`pair.error.${err.code}` as const, err.params);
}

export default function PairScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const tr = useT();
  const { pairWith, machine, unpairedNotice } = useRelay();
  // agentrelay://pair?d=... (QR opened by the system camera) lands here with `d`.
  const { d } = useLocalSearchParams<{ d?: string }>();
  const [permission, requestPermission] = useCameraPermissions();
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Kept as the error, and put into words when shown.
  const [error, setError] = useState<Error | null>(null);
  /** The code being (or last successfully) paired with: the camera reports the same QR many times. */
  const handled = useRef<string | null>(null);
  /** The pairing link (`d`) whose attempt has finished. Until then the screen shows it as busy. */
  const [linkDone, setLinkDone] = useState<string | null>(null);
  const busy = submitting || (Boolean(d) && linkDone !== d);

  /** Pairs and leaves the screen, or shows why not (false). State changes only after the attempt. */
  const pair = useCallback(
    async (value: string): Promise<boolean> => {
      try {
        await pairWith(value);
        if (Platform.OS !== 'web') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        router.replace('/');
        return true;
      } catch (err) {
        handled.current = null;
        setError(err instanceof Error ? err : new Error(String(err)));
        if (Platform.OS !== 'web') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        return false;
      }
    },
    [pairWith],
  );

  const submit = useCallback(
    async (text: string) => {
      const value = text.trim();
      if (!value || busy || handled.current === value) return;
      handled.current = value;
      setSubmitting(true);
      setError(null);
      await pair(value);
      setSubmitting(false);
    },
    [busy, pair],
  );

  // A pairing link opened from outside the app (agentrelay://pair?d=…): pair with it once. If that
  // fails (on iOS the first attempt can run before the user allowed network access), the code is put
  // in the box so one tap on Pair retries; opening the same link again does not re-run this effect.
  useEffect(() => {
    if (!d) return;
    const value = OFFER_PREFIX + d;
    if (handled.current === value) return;
    handled.current = value;
    void pair(value)
      .then((ok) => {
        if (!ok) setCode(value);
      })
      .finally(() => setLinkDone(d));
  }, [d, pair]);

  const paste = async () => {
    const text = await Clipboard.getStringAsync();
    setCode(text);
    if (text.trim().startsWith(OFFER_PREFIX)) void submit(text);
  };

  const canScan = Platform.OS !== 'web' && permission?.granted;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <NavBar title={tr('nav.pair')} left={router.canGoBack() ? undefined : null} />
      <ScrollView contentContainerStyle={[styles.page, { paddingBottom: 40 + insets.bottom }]} keyboardShouldPersistTaps="handled">
        {unpairedNotice ? (
          <Text style={[styles.error, { color: t.warn, backgroundColor: t.warnSoft }]}>{unpairedNotice}</Text>
        ) : null}
        <Text style={[styles.lead, { color: t.text }]}>{tr('pair.lead')}</Text>
        <View style={[styles.cmd, { backgroundColor: t.code }]}>
          <Text selectable style={[styles.cmdText, { color: t.text }]}>
            npm run agent-relay -- pair
          </Text>
        </View>
        <Text style={[styles.note, { color: t.muted }]}>{tr('pair.scanNote')}</Text>
        {machine ? (
          <Text style={[styles.note, { color: t.warn }]}>{tr('pair.replaceWarning', { name: machine.machineName })}</Text>
        ) : null}

        {Platform.OS !== 'web' ? (
          <View style={[styles.cameraBox, { backgroundColor: t.raised }]}>
            {busy ? null : canScan ? (
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={busy ? undefined : (result) => void submit(result.data)}
              />
            ) : (
              <Pressable onPress={requestPermission} style={styles.cameraPrompt} accessibilityRole="button">
                <Camera size={28} color={t.muted} strokeWidth={1.75} />
                <Text style={{ color: t.accent, fontSize: 16, fontWeight: '600' }}>
                  {permission?.canAskAgain === false ? tr('pair.cameraDenied') : tr('pair.openCamera')}
                </Text>
              </Pressable>
            )}
            {busy ? (
              <View style={[StyleSheet.absoluteFill, styles.busy]}>
                <ActivityIndicator color="#fff" />
                <Text style={styles.busyText}>{tr('pair.pairing')}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <Text style={[styles.or, { color: t.muted }]}>{tr('pair.or')}</Text>
        <TextInput
          value={code}
          onChangeText={setCode}
          placeholder="agentrelay://pair?d=…"
          placeholderTextColor={t.faint}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          style={[styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.code }]}
        />
        <View style={styles.buttons}>
          <Pressable onPress={paste} style={[styles.button, { backgroundColor: t.raised }]} accessibilityRole="button">
            <ClipboardPaste size={16} color={t.text} />
            <Text style={{ color: t.text, fontWeight: '600' }}>{tr('pair.paste')}</Text>
          </Pressable>
          <Pressable
            onPress={() => void submit(code)}
            disabled={busy || !code.trim()}
            style={[styles.button, { backgroundColor: t.primary, opacity: busy || !code.trim() ? 0.4 : 1 }]}
            accessibilityRole="button"
          >
            {busy ? <ActivityIndicator color={t.onPrimary} /> : <Text style={{ color: t.onPrimary, fontWeight: '600' }}>{tr('pair.submit')}</Text>}
          </Pressable>
        </View>
        {error ? <Text style={[styles.error, { color: t.bad, backgroundColor: t.badSoft }]}>{errorText(error, tr)}</Text> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 12, paddingBottom: 40 },
  lead: { fontSize: 17, fontWeight: '600' },
  cmd: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 },
  cmdText: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 15 },
  note: { fontSize: 13, lineHeight: 19 },
  cameraBox: { height: 300, borderRadius: 24, overflow: 'hidden', marginTop: 4, borderCurve: 'continuous' },
  cameraPrompt: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  busy: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.55)', gap: 8 },
  busyText: { color: '#fff' },
  or: { fontSize: 13, marginTop: 8 },
  input: { minHeight: 72, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 12, fontSize: 13 },
  buttons: { flexDirection: 'row', gap: 10 },
  button: { flex: 1, height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  error: { borderRadius: 12, padding: 12, fontSize: 14, overflow: 'hidden' },
});
