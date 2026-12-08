import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { artifactRelativePath } from '../artifact-path';
import { Markdown, MarkdownImageContext, MarkdownLinkContext } from '../components/Markdown';
import { useT } from '../i18n';
import { useRelay } from '../relay/RelayProvider';
import { useTheme } from '../theme';

type Loaded = { format: 'diff' | 'markdown' | 'text' | 'image'; text: string; truncated?: boolean };
const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** One changed file's diff, an artifact document, or a screenshot. */
export default function FileScreen() {
  const t = useTheme();
  const tr = useT();
  const { id, path } = useLocalSearchParams<{ id: string; path: string }>();
  const { query } = useRelay();
  const { width } = useWindowDimensions();
  const [file, setFile] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aspect, setAspect] = useState(16 / 10);
  const [wrap, setWrap] = useState(true);

  useEffect(() => {
    query({ type: 'read_change', sessionId: id, path })
      .then((m) => {
        if (m.type === 'change_text') setFile({ format: m.format, text: m.text, ...(m.truncated ? { truncated: true } : {}) });
      })
      .catch((err: Error) => setError(err.message));
  }, [id, path, query]);

  useEffect(() => {
    if (file?.format === 'image') Image.getSize(file.text, (w, h) => h > 0 && setAspect(w / h), () => {});
  }, [file]);

  const lines = useMemo(() => (file?.format === 'diff' || file?.format === 'text' ? file.text.split('\n') : []), [file]);
  const title = path.split('/').pop() ?? path;

  if (error) return <Text style={[styles.message, { color: t.bad }]}>{error}</Text>;
  if (!file) return <ActivityIndicator style={{ marginTop: 60 }} />;

  const header = <Stack.Screen options={{ title }} />;
  const truncatedNote = file.truncated ? <Text style={[styles.note, { color: t.warn }]}>{tr('file.truncated')}</Text> : null;

  if (file.format === 'image') {
    return (
      <ScrollView contentContainerStyle={{ padding: 12 }} maximumZoomScale={4} minimumZoomScale={1}>
        {header}
        <Image source={{ uri: file.text }} style={{ width: width - 24, height: (width - 24) / aspect, borderRadius: 8 }} resizeMode="contain" />
      </ScrollView>
    );
  }
  if (file.format === 'markdown') {
    // Antigravity documents embed their screenshots by absolute path; open them from the artifact folder.
    const conversationId = id.startsWith('antigravity:') ? id.slice('antigravity:'.length) : undefined;
    const openImage = (src: string) => {
      const rel = conversationId ? artifactRelativePath(src, conversationId, path) : undefined;
      if (rel) router.push({ pathname: '/file', params: { id, path: rel } });
      else Alert.alert(tr('file.imageUnavailable.title'), tr('file.imageUnavailable.message'));
    };
    // Links between a conversation's documents (walkthrough.md → task.md) open in place.
    const openLink = (href: string) => {
      const rel = conversationId ? artifactRelativePath(href, conversationId, path) : undefined;
      return rel ? () => router.push({ pathname: '/file', params: { id, path: rel } }) : undefined;
    };
    return (
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        {header}
        {truncatedNote}
        <MarkdownImageContext.Provider value={conversationId ? openImage : null}>
          <MarkdownLinkContext.Provider value={conversationId ? openLink : null}>
            <Markdown text={file.text} />
          </MarkdownLinkContext.Provider>
        </MarkdownImageContext.Provider>
      </ScrollView>
    );
  }
  const list = (
    <FlatList
      data={lines}
      keyExtractor={(_, i) => String(i)}
      initialNumToRender={60}
      renderItem={({ item }) => {
        const kind = file.format !== 'diff' ? '' : item.startsWith('@@') ? 'hunk' : item.startsWith('+') && !item.startsWith('+++') ? 'add' : item.startsWith('-') && !item.startsWith('---') ? 'del' : '';
        const bg = kind === 'add' ? t.okSoft : kind === 'del' ? t.badSoft : kind === 'hunk' ? t.accentSoft : 'transparent';
        const fg = kind === 'add' ? t.ok : kind === 'del' ? t.bad : kind === 'hunk' ? t.accent : t.text;
        return (
          <Text selectable style={[styles.line, { backgroundColor: bg, color: fg }]}>
            {item || ' '}
          </Text>
        );
      }}
    />
  );
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title,
          headerRight: () => (
            <Pressable onPress={() => setWrap((w) => !w)} hitSlop={12} accessibilityRole="button">
              <Text style={{ color: t.accent, fontSize: 15 }}>{wrap ? tr('file.noWrap') : tr('file.wrap')}</Text>
            </Pressable>
          ),
        }}
      />
      {truncatedNote}
      {wrap ? (
        list
      ) : (
        <ScrollView horizontal contentContainerStyle={{ minWidth: width }}>
          {list}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  message: { textAlign: 'center', marginTop: 60, paddingHorizontal: 24 },
  note: { fontSize: 12, paddingHorizontal: 12, paddingVertical: 6 },
  line: { fontFamily: mono, fontSize: 12, lineHeight: 18, paddingHorizontal: 10 },
});
