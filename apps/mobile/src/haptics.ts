import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

/**
 * One table for feedback, used everywhere (never the only feedback, always with a visible change):
 * - select: a pick or toggle, or a write starting (send, stop, answer)
 * - press: a long-press menu opening, a destructive confirmation
 * - success: only for big outcomes (paired, task started)
 * - error: any failure
 */
export const haptic = {
  select() {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
  },
  press() {
    if (Platform.OS !== 'web') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  },
  success() {
    if (Platform.OS !== 'web') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  },
  error() {
    if (Platform.OS !== 'web') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  },
};
