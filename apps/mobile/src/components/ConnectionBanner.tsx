import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { relativeTime } from '../format';
import { useT } from '../i18n';
import { useNow, useRelay } from '../relay/RelayProvider';
import { radius, space, type, useTheme } from '../theme';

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

  // Online: one quiet line under the title. Anything else: a card that says what is going on.
  if (connection.status === 'online') {
    return (
      <View style={styles.line}>
        <View style={[styles.dot, { backgroundColor: dot }]} />
        <Text style={[type.meta, { color: t.muted, flex: 1 }]} numberOfLines={1}>
          {text}
        </Text>
      </View>
    );
  }
  const body = (
    <View style={[styles.banner, { backgroundColor: t.card }]}>
      <View style={[styles.dot, { backgroundColor: dot, marginTop: 6 }]} />
      <Text style={[type.small, { color: t.secondary, flex: 1 }]}>{text}</Text>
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
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  banner: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.card },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
