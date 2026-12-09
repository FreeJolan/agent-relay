import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { macProblems } from '../health-text';
import { useT } from '../i18n';
import { useMacHealth } from '../relay/RelayProvider';
import { useTheme } from '../theme';

const SHOWN = 2;

/** What is wrong on the Mac, above the session list. Nothing when all is well; tap for the full self-check. */
export function MacProblems() {
  const t = useTheme();
  const tr = useT();
  const { errors, health } = useMacHealth();
  const items = macProblems(errors, health?.checks, tr);
  if (items.length === 0) return null;
  const severe = items.some((i) => i.severe);
  const rest = items.length - SHOWN;
  return (
    <Pressable
      onPress={() => router.push('/health')}
      accessibilityRole="button"
      accessibilityLabel={tr('macProblems.a11y')}
      style={({ pressed }) => [styles.card, { backgroundColor: severe ? t.badSoft : t.warnSoft, opacity: pressed ? 0.8 : 1 }]}
    >
      {items.slice(0, SHOWN).map((item) => (
        <View key={item.key} style={styles.item}>
          <Text style={[styles.title, { color: item.severe ? t.bad : t.warn }]} numberOfLines={1}>
            {item.title}
          </Text>
          {item.detail ? (
            <Text style={[styles.detail, { color: t.text }]} numberOfLines={2}>
              {item.detail}
            </Text>
          ) : null}
        </View>
      ))}
      <Text style={[styles.more, { color: t.muted }]}>
        {rest > 0 ? `${tr('macProblems.more', { count: rest })} · ` : ''}
        {tr('macProblems.open')}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12, gap: 8, borderCurve: 'continuous' },
  item: { gap: 2 },
  title: { fontSize: 13, fontWeight: '600' },
  detail: { fontSize: 13, lineHeight: 18 },
  more: { fontSize: 12 },
});
