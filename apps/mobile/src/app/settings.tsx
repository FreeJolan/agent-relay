import type { ConnectionStatus } from '@agent-relay/client';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { Languages, Laptop, LogOut, QrCode, Stethoscope } from 'lucide-react-native';
import { useState } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionSheet } from '../components/Sheet';
import { UpdateSection } from '../components/UpdateSection';
import { Group, GroupRow, NavBar, SectionHeader } from '../components/ui';
import { relativeTime } from '../format';
import { useI18n, type LanguagePreference, type MessageKey } from '../i18n';
import { useNow, useRelay } from '../relay/RelayProvider';
import { space, type, useTheme } from '../theme';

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

/** A label/value line of the technical details. */
function Detail({ label, value }: { label: string; value: string }) {
  const t = useTheme();
  return (
    <View style={styles.detail}>
      <Text style={[type.small, { color: t.muted }]}>{label}</Text>
      <Text selectable style={[type.small, { color: t.text, flexShrink: 1, textAlign: 'right' }]} numberOfLines={2}>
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
  const [languages, setLanguages] = useState(false);
  const insets = useSafeAreaInsets();

  const confirmUnpair = () => {
    // The root layout then moves to the pairing screen.
    const run = () => void unpair();
    if (Platform.OS === 'web') return run();
    Alert.alert(tr('settings.unpair.title'), tr('settings.unpair.message'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('settings.unpair'), style: 'destructive', onPress: run },
    ]);
  };

  const status = tr(STATUS_TEXT[connection.status]);
  const statusLine = connection.status === 'online' && connection.rttMs ? `${status} · ${connection.rttMs} ms` : status;

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <NavBar title={tr('nav.settings')} background={t.grouped} />
      <ScrollView contentContainerStyle={[styles.page, { paddingBottom: 48 + insets.bottom }]}>
        <Group>
          <GroupRow
            icon={Laptop}
            iconColor={connection.status === 'online' ? t.ok : t.warn}
            title={store.machine?.machineName ?? machine?.machineName ?? '—'}
            subtitle={statusLine}
            onPress={() => router.push('/health')}
          />
          <GroupRow icon={Stethoscope} title={tr('nav.health')} onPress={() => router.push('/health')} />
        </Group>

        <SectionHeader title={tr('settings.section.general')} />
        <Group>
          <GroupRow
            icon={Languages}
            title={tr('settings.language')}
            value={tr(LANGUAGES.find((l) => l.value === preference)!.label)}
            onPress={() => setLanguages(true)}
          />
        </Group>

        <UpdateSection />

        <SectionHeader title={tr('settings.section.pairing')} />
        <Group>
          <GroupRow icon={QrCode} title={tr('settings.pairAgain')} onPress={() => router.push('/pair')} />
          {machine ? <GroupRow icon={LogOut} title={tr('settings.unpair')} destructive onPress={confirmUnpair} chevron={false} /> : null}
        </Group>

        <SectionHeader title={tr('settings.section.details')} />
        <Group style={styles.details}>
          <Detail label={tr('settings.appVersion')} value={Constants.expoConfig?.version ?? '—'} />
          <Detail label={tr('settings.daemonVersion')} value={store.machine?.daemonVersion ?? '—'} />
          <Detail label={tr('settings.lastMacMessage')} value={connection.lastMacMessageAt ? relativeTime(connection.lastMacMessageAt, tr, now) : '—'} />
          <Detail label={tr('settings.relayRegion')} value={connection.relayRegion ?? '—'} />
          <Detail label={tr('settings.sessions')} value={store.rev >= 0 ? String(store.list().length) : '—'} />
          <Detail label={tr('settings.encryption')} value={tr('settings.encryptionValue')} />
          <Detail
            label={tr('settings.clockOffset')}
            value={store.machine ? tr('settings.seconds', { count: Math.round(store.machine.clockOffsetMs / 1000) }) : '—'}
          />
          <Detail label={tr('settings.pairedAt')} value={machine ? new Date(machine.pairedAt).toLocaleString(tr('meta.dateLocale')) : '—'} />
          <Detail label={tr('settings.deviceId')} value={machine?.deviceId ?? '—'} />
          <Detail label={tr('settings.machineId')} value={machine?.machineId ?? '—'} />
          <Detail label={tr('settings.relayUrl')} value={machine?.url ?? '—'} />
        </Group>
      </ScrollView>
      <ActionSheet
        visible={languages}
        onClose={() => setLanguages(false)}
        title={tr('settings.language')}
        actions={LANGUAGES.map((option) => ({
          title: tr(option.label),
          selected: option.value === preference,
          onPress: () => setPreference(option.value),
        }))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: space.sm, paddingBottom: 48 },
  details: { paddingVertical: space.xs },
  detail: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md, paddingHorizontal: space.lg, paddingVertical: 8 },
});
