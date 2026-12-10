import { useLocalSearchParams } from 'expo-router';
import { RotateCw } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { Button, IconButton, NavBar } from '../components/ui';
import { useT } from '../i18n';
import { loadImage } from '../relay/images';
import { useRelay } from '../relay/RelayProvider';
import { useTheme, type Theme } from '../theme';
import { allowedInVisual, buildVisualDocument, VISUAL_BOOTSTRAP, type VisualTheme } from '../visual-document';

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

  // Web links open in the browser after asking (a page's own script could post one).
  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let url: string | undefined;
      try {
        const data = JSON.parse(event.nativeEvent.data) as { type?: string; url?: unknown };
        if (data.type === 'link' && typeof data.url === 'string' && /^https?:\/\//i.test(data.url) && data.url.length <= 2048) url = data.url;
      } catch {
        return;
      }
      if (!url) return;
      Alert.alert(tr('visual.openLink'), url, [
        { text: tr('common.cancel'), style: 'cancel' },
        { text: tr('visual.openLinkAction'), onPress: () => void Linking.openURL(url) },
      ]);
    },
    [tr],
  );
  // The page is a document, never a browser: nothing loads in place but the page itself.
  const onShouldStart = useCallback((request: ShouldStartLoadRequest) => allowedInVisual(request.url), []);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <NavBar
        title={title || tr('visual.title')}
        subtitle={file}
        border
        right={<IconButton icon={RotateCw} label={tr('common.retry')} onPress={() => setAttempt((n) => n + 1)} />}
      />
      {document ? (
        <>
          {page?.missingImages ? <Text style={[styles.note, { color: t.warn, backgroundColor: t.warnSoft }]}>{tr('visual.someImages')}</Text> : null}
          <WebView
            key={key}
            style={{ flex: 1, backgroundColor: t.bg }}
            containerStyle={{ paddingBottom: insets.bottom }}
            source={{ html: document }}
            originWhitelist={['*']}
            onShouldStartLoadWithRequest={onShouldStart}
            injectedJavaScriptBeforeContentLoaded={VISUAL_BOOTSTRAP}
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
