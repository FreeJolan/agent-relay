import { router, Stack, useSegments } from 'expo-router';
import { useEffect } from 'react';
import { Platform, Pressable, Text } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { I18nProvider, useT } from '../i18n';
import { RelayProvider, useRelay } from '../relay/RelayProvider';
import { UpdateProvider } from '../updates/UpdateProvider';
import { useTheme } from '../theme';

function AppStack() {
  const t = useTheme();
  const tr = useT();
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
  // iOS sheets have no back button; Android has the system one.
  const cancel =
    Platform.OS === 'ios'
      ? {
          headerLeft: () =>
            router.canGoBack() ? (
              <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button">
                <Text style={{ color: t.accent, fontSize: 16 }}>{tr('common.cancel')}</Text>
              </Pressable>
            ) : null,
        }
      : {};
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: t.bg },
        headerTintColor: t.accent,
        headerTitleStyle: { color: t.text },
        headerShadowVisible: false,
        // iOS 26 puts the previous screen's title in the back button; long machine names crowd the title.
        headerBackButtonDisplayMode: 'minimal',
        contentStyle: { backgroundColor: t.bg },
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Agent Relay' }} />
      <Stack.Screen name="session/[id]" options={{ title: '' }} />
      <Stack.Screen name="pair" options={{ title: tr('nav.pair'), presentation: 'modal', ...cancel }} />
      <Stack.Screen name="settings" options={{ title: tr('nav.settings') }} />
      <Stack.Screen name="health" options={{ title: tr('nav.health') }} />
      <Stack.Screen name="new" options={{ title: tr('nav.newTask'), presentation: 'modal', ...cancel }} />
      <Stack.Screen name="changes/[id]" options={{ title: tr('changes.title') }} />
      <Stack.Screen name="file" options={{ title: '' }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      {/* Edge-to-edge Android does not resize for the keyboard; this tracks the real IME height. */}
      <KeyboardProvider>
        <I18nProvider>
          <RelayProvider>
            <UpdateProvider>
              <StatusBar style="auto" />
              <AppStack />
            </UpdateProvider>
          </RelayProvider>
        </I18nProvider>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}
