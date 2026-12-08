import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { relativeTime } from '../format';
import { useT } from '../i18n';
import { useNow, useRelay } from '../relay/RelayProvider';
import { useTheme } from '../theme';

/** Always-visible line: is the Mac reachable, and when did we last hear from it. */
export function ConnectionBanner() {
  const t = useTheme();
  const tr = useT();
  const { connection, machine, store } = useRelay();
  const now = useNow(5_000);
  const name = store.machine?.machineName ?? machine?.machineName ?? tr('banner.mac');

  let dot = t.faint;
  let text = '';
  switch (connection.status) {
    case 'online': {
      dot = t.ok;
      // The machine name is already the screen title; keep this to one line.
      const time = relativeTime(connection.lastMacMessageAt ?? 0, tr, now);
      text = connection.rttMs ? tr('banner.onlineLatency', { time, ms: connection.rttMs }) : tr('banner.online', { time });
      break;
    }
    case 'connecting':
      dot = t.warn;
      text = connection.detail ? tr('banner.reconnecting') : tr('banner.connecting');
      break;
    case 'waiting_mac':
      dot = t.warn;
      text = tr('banner.waitingMac', { name });
      break;
    case 'not_paired':
      dot = t.bad;
      text = tr('banner.unpaired');
      break;
    case 'stopped':
      text = tr('banner.paused');
      break;
  }

  const body = (
    <View style={[styles.banner, { backgroundColor: t.card, borderColor: t.line }]}>
      <View style={[styles.dot, { backgroundColor: dot }]} />
      <Text style={[styles.text, { color: t.muted }]} numberOfLines={2}>
        {text}
      </Text>
    </View>
  );
  if (connection.status === 'not_paired') {
    return (
      <Pressable accessibilityRole="button" onPress={() => router.push('/pair')}>
        {body}
      </Pressable>
    );
  }
  return body;
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  text: { flex: 1, fontSize: 13 },
});
