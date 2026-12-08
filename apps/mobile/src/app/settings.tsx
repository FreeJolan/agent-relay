import type { ConnectionStatus } from '@agent-relay/client';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { UpdateSection } from '../components/UpdateSection';
import { relativeTime } from '../format';
import { useI18n, type LanguagePreference, type MessageKey } from '../i18n';
import { useNow, useRelay } from '../relay/RelayProvider';
import { useTheme } from '../theme';

const STATUS_TEXT: Record<ConnectionStatus, MessageKey> = {
  online: 'settings.status.online',
  connecting: 'settings.status.connecting',
  waiting_mac: 'settings.status.waitingMac',
  not_paired: 'settings.status.notPaired',
  stopped: 'settings.status.stopped',
};

/** Each language is named in itself (in both catalogs), so anyone can find their own. */
const LANGUAGES: { value: LanguagePreference; label: MessageKey }[] = [
  { value: 'system', label: 'settings.language.system' },
  { value: 'en', label: 'settings.language.en' },
  { value: 'zh', label: 'settings.language.zh' },
];

function Row({ label, value }: { label: string; value: string }) {
  const t = useTheme();
  return (
    <View style={[styles.row, { borderColor: t.line }]}>
      <Text style={[styles.label, { color: t.muted }]}>{label}</Text>
      <Text selectable style={[styles.value, { color: t.text }]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

export default function SettingsScreen() {
  const t = useTheme();
  const { t: tr, preference, setPreference } = useI18n();
  const { machine, connection, store, unpair } = useRelay();
  const now = useNow(5_000);

  const confirmUnpair = () => {
    const run = () => {
      // The root layout then moves to the pairing screen.
      void unpair();
    };
    if (Platform.OS === 'web') {
      run();
      return;
    }
    Alert.alert(tr('settings.unpair.title'), tr('settings.unpair.message'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('settings.unpair'), style: 'destructive', onPress: run },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={[styles.section, { color: t.muted }]}>{tr('settings.section.connection')}</Text>
      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.line }]}>
        <Row label={tr('settings.status')} value={tr(STATUS_TEXT[connection.status])} />
        <Row
          label={tr('settings.lastMacMessage')}
          value={connection.lastMacMessageAt ? relativeTime(connection.lastMacMessageAt, tr, now) : '—'}
        />
        <Row label={tr('settings.rtt')} value={connection.rttMs ? `${connection.rttMs} ms` : '—'} />
        <Row label={tr('settings.relayRegion')} value={connection.relayRegion ?? '—'} />
        <Row label={tr('settings.sessions')} value={store.rev >= 0 ? String(store.list().length) : '—'} />
      </View>

      <Text style={[styles.section, { color: t.muted }]}>{tr('settings.section.mac')}</Text>
      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.line }]}>
        <Row label={tr('settings.name')} value={store.machine?.machineName ?? machine?.machineName ?? '—'} />
        <Row label="Machine ID" value={machine?.machineId ?? '—'} />
        <Row label={tr('settings.daemonVersion')} value={store.machine?.daemonVersion ?? '—'} />
        <Row
          label={tr('settings.clockOffset')}
          value={store.machine ? tr('settings.seconds', { count: Math.round(store.machine.clockOffsetMs / 1000) }) : '—'}
        />
        <Row label={tr('settings.relayUrl')} value={machine?.url ?? '—'} />
      </View>

      <Text style={[styles.section, { color: t.muted }]}>{tr('settings.section.phone')}</Text>
      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.line }]}>
        <Row label={tr('settings.deviceId')} value={machine?.deviceId ?? '—'} />
        <Row label={tr('settings.pairedAt')} value={machine ? new Date(machine.pairedAt).toLocaleString(tr('meta.dateLocale')) : '—'} />
        <Row label={tr('settings.appVersion')} value={Constants.expoConfig?.version ?? '—'} />
        <Row label={tr('settings.encryption')} value={tr('settings.encryptionValue')} />
      </View>

      <Text style={[styles.section, { color: t.muted }]}>{tr('settings.language')}</Text>
      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.line }]}>
        {LANGUAGES.map((option) => {
          const selected = option.value === preference;
          return (
            <Pressable
              key={option.value}
              onPress={() => setPreference(option.value)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              style={({ pressed }) => [styles.row, { borderColor: t.line, backgroundColor: pressed ? t.code : 'transparent' }]}
            >
              <Text style={[styles.label, { color: t.text }]}>{tr(option.label)}</Text>
              {selected ? <Text style={[styles.value, { color: t.accent }]}>✓</Text> : null}
            </Pressable>
          );
        })}
      </View>

      <UpdateSection />

      <Pressable
        onPress={() => router.push('/health')}
        style={[styles.button, { backgroundColor: t.card, borderColor: t.line }]}
        accessibilityRole="button"
      >
        <Text style={{ color: t.accent, fontSize: 16 }}>{tr('nav.health')}</Text>
      </Pressable>
      <Pressable
        onPress={() => router.push('/pair')}
        style={[styles.button, { backgroundColor: t.card, borderColor: t.line }]}
        accessibilityRole="button"
      >
        <Text style={{ color: t.accent, fontSize: 16 }}>{tr('settings.pairAgain')}</Text>
      </Pressable>
      {machine ? (
        <Pressable
          onPress={confirmUnpair}
          style={[styles.button, { backgroundColor: t.card, borderColor: t.line }]}
          accessibilityRole="button"
        >
          <Text style={{ color: t.bad, fontSize: 16 }}>{tr('settings.unpair')}</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 8, paddingBottom: 40 },
  section: { fontSize: 13, fontWeight: '600', marginTop: 12, marginLeft: 4 },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { fontSize: 15 },
  value: { fontSize: 15, flexShrink: 1, textAlign: 'right' },
  button: { marginTop: 12, height: 48, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
});
