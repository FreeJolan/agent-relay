import { router, useLocalSearchParams } from 'expo-router';
import { TextWrap } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { artifactRelativePath } from '../artifact-path';
import { Markdown, MarkdownLinkContext, MarkdownSessionContext } from '../components/Markdown';
import { IconButton, NavBar } from '../components/ui';
import { useT } from '../i18n';
import { useRelay } from '../relay/RelayProvider';
import { useTheme } from '../theme';

type Loaded = { format: 'diff' | 'markdown' | 'text' | 'image'; text: string; truncated?: boolean };
const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

/** One changed file's diff, an artifact document, or a screenshot. */
export default function FileScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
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

  // A diff without git's header lines (diff --git, index, ---, +++): the title already names the file.
  const lines = useMemo(() => {
    if (file?.format === 'text') return file.text.split('\n');
    if (file?.format !== 'diff') return [];
    const all = file.text.split('\n');
    const firstHunk = all.findIndex((l) => l.startsWith('@@'));
    return firstHunk > 0 ? all.slice(firstHunk) : all;
  }, [file]);
  const title = path.split('/').pop() ?? path;

  const header = (
    <NavBar
      title={title}
      border
      right={
        file && file.format !== 'image' && file.format !== 'markdown' ? (
          <IconButton icon={TextWrap} label={wrap ? tr('file.noWrap') : tr('file.wrap')} tone={wrap ? 'default' : 'plain'} onPress={() => setWrap((w) => !w)} />
        ) : undefined
      }
    />
  );
  if (error || !file) {
    return (
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        {header}
        {error ? <Text style={[styles.message, { color: t.bad }]}>{error}</Text> : <ActivityIndicator style={{ marginTop: 60 }} />}
      </View>
    );
  }
  const truncatedNote = file.truncated ? <Text style={[styles.note, { color: t.warn }]}>{tr('file.truncated')}</Text> : null;

  if (file.format === 'image') {
    return (
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        {header}
        <ScrollView contentContainerStyle={{ padding: 12 }} maximumZoomScale={4} minimumZoomScale={1}>
          <Image source={{ uri: file.text }} style={{ width: width - 24, height: (width - 24) / aspect, borderRadius: 8 }} resizeMode="contain" />
        </ScrollView>
      </View>
    );
  }
  if (file.format === 'markdown') {
    // Antigravity documents embed their screenshots by absolute path; they load from the Mac inline.
    const conversationId = id.startsWith('antigravity:') ? id.slice('antigravity:'.length) : undefined;
    // Links between a conversation's documents (walkthrough.md → task.md) open in place.
    const openLink = (href: string) => {
      const rel = conversationId ? artifactRelativePath(href, conversationId, path) : undefined;
      return rel ? () => router.push({ pathname: '/file', params: { id, path: rel } }) : undefined;
    };
    return (
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        {header}
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 + insets.bottom }}>
          {truncatedNote}
          <MarkdownSessionContext.Provider value={id}>
            <MarkdownLinkContext.Provider value={conversationId ? openLink : null}>
              <Markdown text={file.text} size="body" />
            </MarkdownLinkContext.Provider>
          </MarkdownSessionContext.Provider>
        </ScrollView>
      </View>
    );
  }
  const list = (
    <FlatList
      data={lines}
      keyExtractor={(_, i) => String(i)}
      initialNumToRender={60}
      renderItem={({ item }) => {
        const kind = file.format !== 'diff' ? '' : item.startsWith('@@') ? 'hunk' : item.startsWith('+') && !item.startsWith('+++') ? 'add' : item.startsWith('-') && !item.startsWith('---') ? 'del' : '';
        const bg = kind === 'add' ? t.diffAdd : kind === 'del' ? t.diffDel : kind === 'hunk' ? t.code : 'transparent';
        const fg = kind === 'add' ? t.diffAddText : kind === 'del' ? t.diffDelText : kind === 'hunk' ? t.muted : t.text;
        return (
          <Text selectable style={[styles.line, { backgroundColor: bg, color: fg }]}>
            {item || ' '}
          </Text>
        );
      }}
    />
  );
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      {header}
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
