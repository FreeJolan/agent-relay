import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radius, space, type, useTheme } from '../theme';

type Tone = 'info' | 'error';
interface Toast {
  id: number;
  text: string;
  tone: Tone;
}

const ToastContext = createContext<(text: string, tone?: Tone) => void>(() => {});

/** Short confirmations ("Copied", "Queued") near the bottom of the screen; also read out by screen readers. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const seq = useRef(0);
  const show = useCallback((text: string, tone: Tone = 'info') => {
    seq.current += 1;
    setToast({ id: seq.current, text, tone });
    AccessibilityInfo.announceForAccessibility(text);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast ? <ToastView key={toast.id} toast={toast} onDone={() => setToast((cur) => (cur?.id === toast.id ? null : cur))} /> : null}
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

function ToastView({ toast, onDone }: { toast: Toast; onDone: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const animation = Animated.sequence([
      Animated.timing(progress, { toValue: 1, duration: 220, useNativeDriver: true }),
      Animated.delay(toast.tone === 'error' ? 4_000 : 2_200),
      Animated.timing(progress, { toValue: 0, duration: 200, useNativeDriver: true }),
    ]);
    animation.start(({ finished }) => finished && onDone());
    return () => animation.stop();
  }, [progress, toast.tone, onDone]);
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] });
  return (
    <View pointerEvents="none" style={[styles.wrap, { bottom: insets.bottom + 96 }]}>
      <Animated.View
        style={[styles.toast, { backgroundColor: t.dark ? t.raised : t.primary, opacity: progress, transform: [{ translateY }] }]}
        accessibilityLiveRegion="polite"
      >
        <Text style={[type.small, { color: toast.tone === 'error' ? (t.dark ? t.bad : '#FFB4B4') : t.dark ? t.text : t.onPrimary }]} numberOfLines={3}>
          {toast.text}
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: space.xl, right: space.xl, alignItems: 'center' },
  toast: { paddingHorizontal: space.lg, paddingVertical: 10, borderRadius: radius.card, maxWidth: 420, borderCurve: 'continuous' },
});
