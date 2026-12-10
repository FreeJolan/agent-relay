import * as Crypto from 'expo-crypto';
import { useLocalSearchParams } from 'expo-router';
import { RotateCw } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest, WebViewNavigationEvent } from 'react-native-webview/lib/WebViewTypes';
import { Button, IconButton, NavBar } from '../components/ui';
import { useT } from '../i18n';
import { loadImage } from '../relay/images';
import { useRelay } from '../relay/RelayProvider';
import { useTheme, type Theme } from '../theme';
import { allowedInVisual, buildVisualDocument, linkFromMessage, visualBootstrap, type VisualTheme } from '../visual-document';

interface Loaded {
  html: string;
  /** Data URL of each image the page names, by its `src`. */
  images: Record<string, string>;
  /** The page holds the chat's own images: it runs isolated (see visual-document.ts). */
  isolated: boolean;
  missingImages: boolean;
}

function visualTheme(t: Theme): VisualTheme {
  return {
    dark: t.dark,
    background: t.bg,
    foreground: t.text,
    muted: t.raised,
    mutedForeground: t.muted,
    card: t.card,
    border: t.line,
    primary: t.primary,
    primaryForeground: t.onPrimary,
    accent: t.accent,
    destructive: t.bad,
    chart: [t.accent, t.ok, t.attention, t.warn, t.bad],
  };
}

/** An HTML page an Orca chat reply shows inline on the desktop, full screen. */
export default function VisualScreen() {
  const t = useTheme();
  const tr = useT();
  const insets = useSafeAreaInsets();
  const { id, file, title } = useLocalSearchParams<{ id: string; file: string; title?: string }>();
  const { query } = useRelay();
  const [loaded, setLoaded] = useState<{ key: string; page?: Loaded; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const key = `${id}|${file}|${attempt}`;
  /** The page went somewhere else after all (see onLoad below): it is closed, for this attempt. */
  const [left, setLeft] = useState<string>();
  const asking = useRef(false);
  /** After a question, links wait a moment (a double tap asks once). */
  const quietUntil = useRef(0);
  // A fresh secret per load: only the bootstrap knows it, so only real taps reach onMessage.
  const token = useMemo(() => (key ? Crypto.randomUUID().replace(/-/g, '') : ''), [key]);
  const bootstrap = useMemo(() => visualBootstrap(token), [token]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const reply = await query({ type: 'read_visual', sessionId: id, file });
      if (reply.type !== 'visual') throw new Error('unexpected reply');
      const images: Record<string, string> = {};
      let missingImages = false;
      // Through the image cache: the transcript above the link usually loaded them already.
      await Promise.all(
        reply.images.map(async (image) => {
          try {
            images[image.src] = (await loadImage(query, id, { path: image.path })).uri;
          } catch {
            missingImages = true;
          }
        }),
      );
      if (alive) setLoaded({ key, page: { html: reply.html, images, isolated: reply.images.length > 0, missingImages } });
    })().catch((err: unknown) => alive && setLoaded({ key, error: err instanceof Error ? err.message : String(err) }));
    return () => {
      alive = false;
    };
  }, [id, file, query, key]);

  const current = loaded?.key === key ? loaded : undefined;
  const page = current?.page;
  const document = useMemo(() => (page ? buildVisualDocument({ html: page.html, images: page.images, isolated: page.isolated, theme: visualTheme(t) }) : undefined), [page, t]);

  // Web links open in the browser after asking, one question at a time.
  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const url = linkFromMessage(event.nativeEvent.data, token);
      if (!url || asking.current || Date.now() < quietUntil.current) return;
      asking.current = true;
      const done = () => {
        asking.current = false;
        quietUntil.current = Date.now() + 1_000;
      };
      Alert.alert(
        tr('visual.openLink'),
        url,
        [
          { text: tr('common.cancel'), style: 'cancel', onPress: done },
          {
            text: tr('visual.openLinkAction'),
            onPress: () => {
              done();
              void Linking.openURL(url);
            },
          },
        ],
        { cancelable: true, onDismiss: done },
      );
    },
    [tr, token],
  );
  // The page is a document, never a browser: nothing loads in place but the page itself.
  const onShouldStart = useCallback((request: ShouldStartLoadRequest) => allowedInVisual(request.url), []);
  // Android lets a load through when the app does not answer in time; should one start anyway,
  // the WebView goes (whatever loaded would not be under the page's policy).
  const onLoad = useCallback(
    (event: WebViewNavigationEvent) => {
      if (!allowedInVisual(event.nativeEvent.url)) setLeft(key);
    },
    [key],
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <NavBar
        title={title || tr('visual.title')}
        subtitle={file}
        border
        right={<IconButton icon={RotateCw} label={tr('common.retry')} onPress={() => setAttempt((n) => n + 1)} />}
      />
      {left === key ? (
        <View style={styles.center}>
          <Text style={[styles.error, { color: t.secondary }]}>{tr('visual.left')}</Text>
          <Button title={tr('common.retry')} kind="secondary" onPress={() => setAttempt((n) => n + 1)} />
        </View>
      ) : document ? (
        <>
          {page?.missingImages ? <Text style={[styles.note, { color: t.warn, backgroundColor: t.warnSoft }]}>{tr('visual.someImages')}</Text> : null}
          <WebView
            key={key}
            style={{ flex: 1, backgroundColor: t.bg }}
            containerStyle={{ paddingBottom: insets.bottom }}
            source={{ html: document }}
            originWhitelist={['*']}
            onShouldStartLoadWithRequest={onShouldStart}
            onLoadStart={onLoad}
            onNavigationStateChange={(state) => !allowedInVisual(state.url) && setLeft(key)}
            injectedJavaScriptBeforeContentLoaded={bootstrap}
            onMessage={onMessage}
            javaScriptEnabled
            javaScriptCanOpenWindowsAutomatically={false}
            setSupportMultipleWindows={false}
            domStorageEnabled={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            allowsLinkPreview={false}
            geolocationEnabled={false}
            mediaCapturePermissionGrantType="deny"
            mediaPlaybackRequiresUserAction
            incognito
            cacheEnabled={false}
            mixedContentMode="never"
            setDisplayZoomControls={false}
            textZoom={100}
            showsHorizontalScrollIndicator={false}
          />
        </>
      ) : current?.error ? (
        <View style={styles.center}>
          <Text style={[styles.error, { color: t.bad }]}>{current.error}</Text>
          <Button title={tr('common.retry')} kind="secondary" onPress={() => setAttempt((n) => n + 1)} />
        </View>
      ) : (
        <ActivityIndicator style={{ marginTop: 60 }} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: 16, paddingTop: 60, paddingHorizontal: 24 },
  error: { fontSize: 15, lineHeight: 22, textAlign: 'center' },
  note: { fontSize: 13, lineHeight: 18, paddingHorizontal: 16, paddingVertical: 8 },
});
