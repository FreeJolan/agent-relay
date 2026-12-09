import { Check, type LucideIcon } from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '../haptics';
import { radius, space, type, useTheme } from '../theme';

/** A bottom sheet over a dimmed screen. Tap outside (or Android back) closes it. */
export function Sheet({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title?: string; children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [progress] = useState(() => new Animated.Value(0));
  // Keep the modal mounted while the close animation runs.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  useEffect(() => {
    if (visible) {
      Animated.timing(progress, { toValue: 1, duration: 280, easing: Easing.bezier(0.32, 0.72, 0, 1), useNativeDriver: true }).start();
    } else if (mounted) {
      Animated.timing(progress, { toValue: 0, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
  }, [visible, mounted, progress]);

  if (!mounted) return null;
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [400, 0] });
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: t.scrim, opacity: progress }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
      </Animated.View>
      <Animated.View
        style={[
          styles.sheet,
          { backgroundColor: t.grouped, paddingBottom: Math.max(insets.bottom, space.lg), transform: [{ translateY }] },
        ]}
        accessibilityViewIsModal
      >
        <View style={[styles.handle, { backgroundColor: t.faint }]} />
        {title ? <Text style={[type.navTitle, styles.title, { color: t.text }]}>{title}</Text> : null}
        {children}
      </Animated.View>
    </Modal>
  );
}

export interface SheetAction {
  icon?: LucideIcon;
  title: string;
  description?: string;
  destructive?: boolean;
  selected?: boolean;
  onPress: () => void;
}

/** A sheet of actions; it closes before the action runs. */
export function ActionSheet({ visible, onClose, title, actions }: { visible: boolean; onClose: () => void; title?: string; actions: SheetAction[] }) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <ScrollView style={{ maxHeight: height * 0.65 }} bounces={false}>
      <View style={[styles.group, { backgroundColor: t.card }]}>
        {actions.map((action, i) => {
          const Icon = action.icon;
          const color = action.destructive ? t.bad : t.text;
          return (
            <Pressable
              key={action.title}
              onPress={() => {
                haptic.select();
                onClose();
                action.onPress();
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: action.selected }}
              style={({ pressed }) => [styles.action, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.line }, pressed && { backgroundColor: t.pressed }]}
            >
              {Icon ? <Icon size={20} color={action.destructive ? t.bad : t.secondary} strokeWidth={2} /> : null}
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[type.body, { color, fontWeight: action.selected ? '600' : '400' }]}>{action.title}</Text>
                {action.description ? <Text style={[type.small, { color: t.muted }]}>{action.description}</Text> : null}
              </View>
              {action.selected ? <Check size={18} color={t.accent} strokeWidth={2.4} /> : null}
            </Pressable>
          );
        })}
      </View>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.floating,
    borderTopRightRadius: radius.floating,
    paddingTop: space.sm,
    borderCurve: 'continuous',
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 8,
  },
  handle: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, opacity: 0.6, marginBottom: space.sm },
  title: { textAlign: 'center', marginBottom: space.md },
  group: { marginHorizontal: space.lg, borderRadius: radius.card, overflow: 'hidden', borderCurve: 'continuous' },
  action: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: 13, minHeight: 52 },
});
