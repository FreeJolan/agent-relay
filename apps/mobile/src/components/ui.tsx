/**
 * Shared building blocks: the navigation bar, icon buttons, grouped rows, buttons and empty states.
 * Every screen draws its own NavBar (the native header is hidden) so titles can carry a subtitle and
 * the bar looks the same on iOS and Android.
 */
import { router, useNavigation } from 'expo-router';
import { ChevronLeft, ChevronRight, X, type LucideIcon } from 'lucide-react-native';
import { Children, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import { HIT, radius, space, type, useTheme } from '../theme';

const NAV_HEIGHT = 52;

export function IconButton({
  icon: Icon,
  label,
  onPress,
  disabled,
  tone = 'default',
  badge,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: 'default' | 'plain' | 'primary';
  badge?: number;
}) {
  const t = useTheme();
  const bg = tone === 'primary' ? t.primary : tone === 'plain' ? 'transparent' : t.raised;
  const fg = tone === 'primary' ? t.onPrimary : t.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={(HIT - 36) / 2}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.iconButton, { backgroundColor: bg, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}
    >
      <Icon size={18} color={fg} strokeWidth={2.1} />
      {badge ? (
        <View style={[styles.badge, { backgroundColor: t.attention, borderColor: t.bg }]}>
          <Text style={[type.badge, { color: '#fff' }]}>{badge > 99 ? '99+' : badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * Top bar: a leading button (back by default), a centred title with an optional subtitle, and up to
 * two trailing buttons. `modal`: an iOS sheet, which needs no status-bar inset and closes with ✕.
 */
export function NavBar({
  title,
  subtitle,
  left,
  right,
  modal,
  border,
  onTitlePress,
  background,
}: {
  title?: string;
  subtitle?: ReactNode;
  left?: ReactNode | null;
  right?: ReactNode;
  modal?: boolean;
  border?: boolean;
  onTitlePress?: () => void;
  background?: string;
}) {
  const t = useTheme();
  const tr = useT();
  const insets = useSafeAreaInsets();
  // Ask this screen's own navigator: on the first render of a pushed screen the global router state
  // may not include it yet, and nothing re-renders the bar once it does.
  const canGoBack = useNavigation().canGoBack();
  const leading =
    left !== undefined ? (
      left
    ) : canGoBack ? (
      <IconButton icon={modal ? X : ChevronLeft} label={modal ? tr('common.close') : tr('common.back')} onPress={() => router.back()} tone="plain" />
    ) : null;
  const titleBlock = (
    <View style={styles.titleBlock}>
      {title ? (
        <Text style={[type.navTitle, { color: t.text }]} numberOfLines={1}>
          {title}
        </Text>
      ) : null}
      {typeof subtitle === 'string' ? (
        <Text style={[type.navSubtitle, { color: t.muted }]} numberOfLines={1}>
          {subtitle}
        </Text>
      ) : (
        subtitle
      )}
    </View>
  );
  return (
    <View
      style={[
        styles.nav,
        {
          paddingTop: modal ? 0 : insets.top,
          height: NAV_HEIGHT + (modal ? 0 : insets.top),
          backgroundColor: background ?? t.bg,
          borderBottomColor: border ? t.line : 'transparent',
        },
      ]}
    >
      <View style={styles.side}>{leading}</View>
      {onTitlePress ? (
        <Pressable onPress={onTitlePress} style={styles.titlePress} accessibilityRole="button">
          {titleBlock}
        </Pressable>
      ) : (
        titleBlock
      )}
      <View style={[styles.side, styles.sideRight]}>{Children.toArray(right)}</View>
    </View>
  );
}

/** A heading above a group of rows. */
export function SectionHeader({ title, count, action, flush }: { title: string; count?: number; action?: ReactNode; flush?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.sectionHeader, flush && { paddingHorizontal: space.xs }]}>
      <Text style={[type.section, { color: t.muted, flex: 1 }]} accessibilityRole="header">
        {title}
        {count !== undefined ? <Text style={{ fontWeight: '400' }}>{`  ${count}`}</Text> : null}
      </Text>
      {action}
    </View>
  );
}

/** Inset grouped card holding rows separated by hairlines. */
export function Group({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const items = Children.toArray(children).filter(Boolean);
  return (
    <View style={[styles.group, { backgroundColor: t.card }, style]}>
      {items.map((child, i) => (
        <View key={i}>
          {i > 0 ? <View style={[styles.separator, { backgroundColor: t.line }]} /> : null}
          {child}
        </View>
      ))}
    </View>
  );
}

/** A tappable row in a Group: optional icon, title, subtitle, trailing value and chevron. */
export function GroupRow({
  icon: Icon,
  iconColor,
  title,
  subtitle,
  value,
  onPress,
  chevron = Boolean(onPress),
  destructive,
  trailing,
}: {
  icon?: LucideIcon;
  iconColor?: string;
  title: string;
  subtitle?: string;
  value?: string;
  onPress?: () => void;
  chevron?: boolean;
  destructive?: boolean;
  trailing?: ReactNode;
}) {
  const t = useTheme();
  const body = (
    <View style={styles.row}>
      {Icon ? <Icon size={18} color={destructive ? t.bad : (iconColor ?? t.secondary)} strokeWidth={2} /> : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[type.body, { color: destructive ? t.bad : t.text }]}>{title}</Text>
        {subtitle ? <Text style={[type.small, { color: t.muted }]}>{subtitle}</Text> : null}
      </View>
      {value ? (
        <Text style={[type.body, { color: t.muted, maxWidth: '50%' }]} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {trailing}
      {chevron ? <ChevronRight size={16} color={t.faint} /> : null}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => (pressed ? { backgroundColor: t.pressed } : null)}>
      {body}
    </Pressable>
  );
}

export function Button({
  title,
  onPress,
  kind = 'primary',
  icon: Icon,
  busy,
  disabled,
  style,
}: {
  title: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'destructive' | 'plain';
  icon?: LucideIcon;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const bg = kind === 'primary' ? t.primary : kind === 'destructive' ? t.bad : kind === 'secondary' ? t.raised : 'transparent';
  const fg = kind === 'primary' ? t.onPrimary : kind === 'destructive' ? '#fff' : kind === 'plain' ? t.accent : t.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      style={({ pressed }) => [styles.button, { backgroundColor: bg, opacity: disabled ? 0.4 : pressed ? 0.75 : 1 }, style]}
    >
      {busy ? <ActivityIndicator size="small" color={fg} /> : Icon ? <Icon size={17} color={fg} strokeWidth={2.2} /> : null}
      <Text style={[type.button, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

/** Empty, loading and error states: icon, title, one sentence, optional action. */
export function StateView({
  icon: Icon,
  title,
  body,
  action,
  loading,
}: {
  icon?: LucideIcon;
  title?: string;
  body?: string;
  action?: ReactNode;
  loading?: boolean;
}) {
  const t = useTheme();
  return (
    <View style={styles.state}>
      {loading ? <ActivityIndicator /> : Icon ? <Icon size={28} color={t.muted} strokeWidth={1.75} /> : null}
      {title ? <Text style={[styles.stateTitle, { color: t.text }]}>{title}</Text> : null}
      {body ? <Text style={[styles.stateBody, { color: t.muted }]}>{body}</Text> : null}
      {action}
    </View>
  );
}

/** Small rounded label (status, counts). */
export function Pill({ label, color, background }: { label: string; color: string; background: string }) {
  return (
    <View style={[styles.pill, { backgroundColor: background }]}>
      <Text style={[type.badge, { color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  nav: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  side: { minWidth: 88, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.xs },
  sideRight: { justifyContent: 'flex-end' },
  titleBlock: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  titlePress: { flex: 1 },
  iconButton: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg + space.xs, paddingTop: space.lg, paddingBottom: space.sm },
  group: { marginHorizontal: space.lg, borderRadius: radius.card, overflow: 'hidden', borderCurve: 'continuous' },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: space.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, minHeight: HIT + 4, paddingVertical: 10 },
  button: {
    minHeight: HIT,
    borderRadius: radius.control,
    paddingHorizontal: space.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    borderCurve: 'continuous',
  },
  state: { alignItems: 'center', paddingHorizontal: space.xxl, paddingVertical: 48, gap: space.sm },
  stateTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600', textAlign: 'center', marginTop: space.xs },
  stateBody: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  pill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill },
});
