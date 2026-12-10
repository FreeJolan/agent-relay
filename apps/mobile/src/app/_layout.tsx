import { router, Stack, useSegments } from 'expo-router';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StatusBar } from 'expo-status-bar';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ImageViewerProvider } from '../components/Images';
import { ToastProvider } from '../components/Toast';
import { I18nProvider } from '../i18n';
import { RelayProvider, useRelay } from '../relay/RelayProvider';
import { UpdateProvider } from '../updates/UpdateProvider';
import { useTheme } from '../theme';

function AppStack() {
  const t = useTheme();
  // Once the phone is no longer paired (unpaired here, or revoked on the Mac), leave whatever screen
  // is open for the pairing screen, which explains what happened. The session list redirects itself.
  const { loaded, machine } = useRelay();
  const segments: string[] = useSegments();
  const elsewhere = segments.length > 0 && segments[0] !== 'pair';
  useEffect(() => {
    if (!loaded || machine || !elsewhere) return;
    if (router.canDismiss()) router.dismissAll();
    router.replace('/pair');
  }, [loaded, machine, elsewhere]);
  // Every screen draws its own NavBar (title + subtitle, same look on iOS and Android); the native
  // stack still gives the platform transitions and the iOS swipe-back gesture.
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }}>
      <Stack.Screen name="index" options={{ contentStyle: { backgroundColor: t.grouped } }} />
      <Stack.Screen name="session/[id]" />
      <Stack.Screen name="pair" />
      <Stack.Screen name="settings" options={{ contentStyle: { backgroundColor: t.grouped } }} />
      <Stack.Screen name="health" options={{ contentStyle: { backgroundColor: t.grouped } }} />
      <Stack.Screen name="changelog" options={{ contentStyle: { backgroundColor: t.grouped } }} />
      <Stack.Screen name="new" options={{ presentation: 'modal', contentStyle: { backgroundColor: t.grouped } }} />
      <Stack.Screen name="changes/[id]" />
      <Stack.Screen name="file" />
      <Stack.Screen name="visual" />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        {/* Edge-to-edge Android does not resize for the keyboard; this tracks the real IME height. */}
        <KeyboardProvider>
          <I18nProvider>
            <RelayProvider>
              <UpdateProvider>
                <ToastProvider>
                  <ImageViewerProvider>
                    <StatusBar style="auto" />
                    <AppStack />
                  </ImageViewerProvider>
                </ToastProvider>
              </UpdateProvider>
            </RelayProvider>
          </I18nProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
