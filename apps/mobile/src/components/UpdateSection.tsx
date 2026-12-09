import { router } from 'expo-router';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { relativeTime } from '../format';
import { useI18n, useT, type T } from '../i18n';
import { useNow } from '../relay/RelayProvider';
import { useTheme } from '../theme';
import { notesText, releasesBetween, type ReleaseManifest } from '../updates/manifest';
import { useAppUpdate, type UpdateState } from '../updates/UpdateProvider';
import { Markdown } from './Markdown';
import { SectionHeader } from './ui';

/** How many releases' notes fit in the card; the changelog has the rest. */
const CARD_RELEASES = 3;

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

/** What changed between the installed version and `release`, newest first. */
function PendingNotes({ release, current }: { release: ReleaseManifest; current: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const pending = releasesBetween(release.releases, current, release.version);
  if (!pending.length) return null;
  const shown = pending.slice(0, CARD_RELEASES);
  return (
    <View style={[styles.notes, { borderColor: t.line }]}>
      <Text style={[styles.notesTitle, { color: t.muted }]}>{tr('updates.whatsNew')}</Text>
      {shown.map((r) => (
        <View key={r.version} style={styles.notesRelease}>
          {pending.length > 1 ? <Text style={[styles.notesVersion, { color: t.text }]}>{r.version}</Text> : null}
          <Markdown text={notesText(r, locale)} size="small" />
        </View>
      ))}
      {pending.length > shown.length ? (
        <Text style={[styles.note, { color: t.muted }]}>{tr('updates.olderInChangelog')}</Text>
      ) : null}
    </View>
  );
}

/** The "Updates" part of Settings: the state of the last check and what can be done about it. */
export function UpdateSection() {
  const t = useTheme();
  const tr = useT();
  const now = useNow(30_000);
  const { supported, state, check, install, currentVersion } = useAppUpdate();
  if (!supported) return null;

  const release = state.phase === 'available' || state.phase === 'failed' ? state.release : undefined;
  const status = statusText(state, tr, now);
  const failed = state.phase === 'failed';
  const busy = state.phase === 'checking' || state.phase === 'downloading';
  const ios = Platform.OS === 'ios';
  const incoming = state.phase === 'downloading' ? state.release : release;

  return (
    <>
      <SectionHeader title={tr('updates.section')} />
      <View style={[styles.card, { backgroundColor: t.card }]}>
        {status ? (
          <View style={styles.status}>
            {busy ? <ActivityIndicator size="small" /> : null}
            <Text style={[styles.statusText, { color: failed ? t.bad : t.text }]}>{status}</Text>
          </View>
        ) : null}
        {incoming ? <PendingNotes release={incoming} current={currentVersion} /> : null}
        {ios ? <Text style={[styles.note, { color: t.muted }]}>{tr('updates.iosNote')}</Text> : null}
        {release && !ios ? <Text style={[styles.note, { color: t.muted }]}>{tr('updates.installHint')}</Text> : null}
        <View style={styles.actions}>
          {release ? (
            <Pressable onPress={install} style={[styles.action, { backgroundColor: t.primary }]} accessibilityRole="button">
              <Text style={[styles.primaryText, { color: t.onPrimary }]}>{ios ? tr('updates.openTestFlight') : tr('updates.install')}</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={check}
              disabled={busy}
              style={[styles.action, { backgroundColor: t.raised, opacity: busy ? 0.5 : 1 }]}
              accessibilityRole="button"
            >
              <Text style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>{tr('updates.check')}</Text>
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
          <Pressable onPress={() => router.push('/changelog')} style={styles.link} accessibilityRole="link">
            <Text style={{ color: t.accent, fontSize: 15 }}>{tr('updates.changelog')}</Text>
          </Pressable>
        </View>
      </View>
    </>
  );
}

/**
 * A one-line note above the session list: a newer version can be installed, or this one was just
 * installed and has notes to show.
 */
export function UpdateBanner() {
  const t = useTheme();
  const tr = useT();
  const { banner, dismissBanner, whatsNew, dismissWhatsNew, currentVersion } = useAppUpdate();
  if (!banner && !whatsNew) return null;
  const text = banner ? tr('updates.banner', { version: banner.version }) : tr('updates.updated', { version: currentVersion });
  const action = banner ? tr('updates.bannerAction') : tr('updates.updatedAction');
  const open = () => {
    if (banner) return router.push('/settings');
    router.push({ pathname: '/changelog', params: { since: whatsNew! } });
    dismissWhatsNew();
  };
  return (
    <View style={[styles.banner, { backgroundColor: t.card }]}>
      <Pressable onPress={open} style={styles.bannerMain} accessibilityRole="button">
        <Text style={[styles.bannerText, { color: t.text }]} numberOfLines={1}>
          {text}
        </Text>
        <Text style={{ color: t.accent, fontSize: 14 }}>{action}</Text>
      </Pressable>
      <Pressable onPress={banner ? dismissBanner : dismissWhatsNew} hitSlop={10} accessibilityRole="button" accessibilityLabel={tr('updates.dismiss')}>
        <Text style={{ color: t.faint, fontSize: 16 }}>×</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 16, borderRadius: 16, padding: 16, gap: 10, borderCurve: 'continuous' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusText: { fontSize: 15, flexShrink: 1 },
  note: { fontSize: 13, lineHeight: 18 },
  notes: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, gap: 8 },
  notesTitle: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  notesRelease: { gap: 4 },
  notesVersion: { fontSize: 14, lineHeight: 19, fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16 },
  action: { height: 40, paddingHorizontal: 16, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 15, fontWeight: '600' },
  link: { height: 40, justifyContent: 'center' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  bannerMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  bannerText: { flex: 1, fontSize: 14 },
});
