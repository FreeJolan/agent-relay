import { router } from 'expo-router';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { relativeTime } from '../format';
import { useT, type T } from '../i18n';
import { useNow } from '../relay/RelayProvider';
import { useTheme } from '../theme';
import { useAppUpdate, type UpdateState } from '../updates/UpdateProvider';

function statusText(state: UpdateState, t: T, now: number): string | null {
  switch (state.phase) {
    case 'idle':
      return null;
    case 'checking':
      return t('updates.checking');
    case 'current':
      return t('updates.current', { time: relativeTime(state.checkedAt, t, now) });
    case 'available': {
      const size = Platform.OS === 'android' ? state.release.android?.size : undefined;
      return size
        ? t('updates.availableSize', { version: state.release.version, size: Math.round(size / 1_000_000) })
        : t('updates.available', { version: state.release.version });
    }
    case 'downloading':
      return state.progress === null
        ? t('updates.downloadingUnknown')
        : t('updates.downloading', { percent: Math.round(state.progress * 100) });
    case 'failed':
      return t(`updates.failed.${state.error}`, { message: state.message });
  }
}

/** The "Updates" part of Settings: the state of the last check and what can be done about it. */
export function UpdateSection() {
  const t = useTheme();
  const tr = useT();
  const now = useNow(30_000);
  const { supported, state, check, install } = useAppUpdate();
  if (!supported) return null;

  const release = state.phase === 'available' || state.phase === 'failed' ? state.release : undefined;
  const status = statusText(state, tr, now);
  const failed = state.phase === 'failed';
  const busy = state.phase === 'checking' || state.phase === 'downloading';
  const ios = Platform.OS === 'ios';

  return (
    <>
      <Text style={[styles.section, { color: t.muted }]}>{tr('updates.section')}</Text>
      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.line }]}>
        {status ? (
          <View style={styles.status}>
            {busy ? <ActivityIndicator size="small" /> : null}
            <Text style={[styles.statusText, { color: failed ? t.bad : t.text }]}>{status}</Text>
          </View>
        ) : null}
        {ios ? <Text style={[styles.note, { color: t.muted }]}>{tr('updates.iosNote')}</Text> : null}
        {release && !ios ? <Text style={[styles.note, { color: t.muted }]}>{tr('updates.installHint')}</Text> : null}
        <View style={styles.actions}>
          {release ? (
            <Pressable onPress={install} style={[styles.action, { backgroundColor: t.accent }]} accessibilityRole="button">
              <Text style={styles.primaryText}>{ios ? tr('updates.openTestFlight') : tr('updates.install')}</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={check}
              disabled={busy}
              style={[styles.action, { borderColor: t.line, borderWidth: StyleSheet.hairlineWidth, opacity: busy ? 0.5 : 1 }]}
              accessibilityRole="button"
            >
              <Text style={{ color: t.accent, fontSize: 15 }}>{tr('updates.check')}</Text>
            </Pressable>
          )}
          {state.phase === 'failed' && state.error === 'download' && release?.android && !ios ? (
            <Pressable onPress={() => void Linking.openURL(release.android!.url)} style={styles.link} accessibilityRole="link">
              <Text style={{ color: t.accent, fontSize: 15 }}>{tr('updates.openInBrowser')}</Text>
            </Pressable>
          ) : null}
          {ios && !release ? (
            <Pressable onPress={() => void Linking.openURL('itms-beta://')} style={styles.link} accessibilityRole="link">
              <Text style={{ color: t.accent, fontSize: 15 }}>{tr('updates.openTestFlight')}</Text>
            </Pressable>
          ) : null}
          {release?.notesUrl ? (
            <Pressable onPress={() => void Linking.openURL(release.notesUrl!)} style={styles.link} accessibilityRole="link">
              <Text style={{ color: t.accent, fontSize: 15 }}>{tr('updates.notes')}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </>
  );
}

/** A one-line note above the session list when a newer version can be installed. */
export function UpdateBanner() {
  const t = useTheme();
  const tr = useT();
  const { banner, dismissBanner } = useAppUpdate();
  if (!banner) return null;
  return (
    <View style={[styles.banner, { backgroundColor: t.card, borderColor: t.line }]}>
      <Pressable onPress={() => router.push('/settings')} style={styles.bannerMain} accessibilityRole="button">
        <Text style={[styles.bannerText, { color: t.text }]} numberOfLines={1}>
          {tr('updates.banner', { version: banner.version })}
        </Text>
        <Text style={{ color: t.accent, fontSize: 14 }}>{tr('updates.bannerAction')}</Text>
      </Pressable>
      <Pressable onPress={dismissBanner} hitSlop={10} accessibilityRole="button" accessibilityLabel={tr('updates.dismiss')}>
        <Text style={{ color: t.faint, fontSize: 16 }}>×</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { fontSize: 13, fontWeight: '600', marginTop: 12, marginLeft: 4 },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 10 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusText: { fontSize: 15, flexShrink: 1 },
  note: { fontSize: 13, lineHeight: 18 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16 },
  action: { height: 40, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  link: { height: 40, justifyContent: 'center' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bannerMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  bannerText: { flex: 1, fontSize: 14 },
});
