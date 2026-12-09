import { useLocalSearchParams } from 'expo-router';
import { ScrollText } from 'lucide-react-native';
import { useEffect } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Markdown } from '../components/Markdown';
import { Button, NavBar, Pill, StateView } from '../components/ui';
import { useI18n } from '../i18n';
import { space, type, useTheme } from '../theme';
import { compareVersions, notesText, type ReleaseNotes } from '../updates/manifest';
import { useAppUpdate } from '../updates/UpdateProvider';

/** One release: version, date, what kind of release it is for this phone, and its notes. */
function Release({ release, current, since }: { release: ReleaseNotes; current: string; since?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const order = compareVersions(release.version, current);
  // Came with the update that was just installed (opened from "Updated to …").
  const justArrived = since !== undefined && order <= 0 && compareVersions(release.version, since) > 0;
  return (
    <View style={[styles.card, { backgroundColor: t.card }]}>
      <View style={styles.head}>
        <Text style={[styles.version, { color: t.text }]}>{release.version}</Text>
        {release.date ? <Text style={[type.small, { color: t.muted }]}>{release.date}</Text> : null}
        <View style={{ flex: 1 }} />
        {order > 0 ? <Pill label={tr('changelog.available')} color={t.accent} background={t.accentSoft} /> : null}
        {order === 0 ? <Pill label={tr('changelog.current')} color={t.ok} background={t.okSoft} /> : null}
        {justArrived && order < 0 ? <Pill label={tr('changelog.new')} color={t.accent} background={t.accentSoft} /> : null}
      </View>
      <Markdown text={notesText(release, locale)} size="body" />
    </View>
  );
}

/** Every release's notes, newest first, from the release manifest. */
export default function ChangelogScreen() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const insets = useSafeAreaInsets();
  const { since } = useLocalSearchParams<{ since?: string }>();
  const { manifest, changelog, loadChangelog, currentVersion } = useAppUpdate();

  // The settings check usually fetched it already; otherwise (or when it has no notes) fetch now.
  const needsLoad = !manifest?.releases && changelog.phase === 'idle';
  useEffect(() => {
    if (needsLoad) loadChangelog();
  }, [needsLoad, loadChangelog]);

  const releases = manifest?.releases ?? [];
  const github = manifest?.notesUrl;

  let body;
  if (releases.length) {
    body = releases.map((release) => <Release key={release.version} release={release} current={currentVersion} since={since} />);
  } else if (changelog.phase === 'failed') {
    body = (
      <StateView
        icon={ScrollText}
        title={tr('changelog.failed')}
        body={changelog.message}
        action={<Button title={tr('common.retry')} kind="secondary" onPress={loadChangelog} />}
      />
    );
  } else if (manifest && changelog.phase === 'idle') {
    body = <StateView icon={ScrollText} title={tr('changelog.empty')} />;
  } else {
    body = <StateView loading />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <NavBar title={tr('updates.changelog')} background={t.grouped} />
      <ScrollView contentContainerStyle={[styles.page, { paddingBottom: 48 + insets.bottom }]}>
        {body}
        {github ? (
          <Pressable onPress={() => void Linking.openURL(github)} style={styles.link} accessibilityRole="link">
            <Text style={{ color: t.accent, fontSize: 15 }}>{tr('changelog.github')}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.lg, gap: space.md },
  card: { borderRadius: 16, padding: 16, gap: 10, borderCurve: 'continuous' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  version: { fontSize: 17, lineHeight: 22, fontWeight: '700', fontVariant: ['tabular-nums'] },
  link: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
