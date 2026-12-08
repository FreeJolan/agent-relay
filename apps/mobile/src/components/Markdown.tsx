/**
 * Small Markdown renderer for agent replies: headings, paragraphs, lists,
 * quotes, fenced code, tables (as monospace), and inline **bold**, `code`,
 * [links](url) and ![images](src). Enough for what coding agents write; no dependency.
 */
import { createContext, Fragment, memo, useContext, type ReactNode } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useT } from '../i18n';
import { parseBlocks } from '../markdown-parse';
import { useTheme, type Theme } from '../theme';

/** Screens that can show an image reference (artifact documents) provide a handler; others show a label. */
export const MarkdownImageContext = createContext<((src: string) => void) | null>(null);

/**
 * Screens that can open a linked file on the Mac (an Antigravity artifact) provide this: it returns
 * how to open `href`, or undefined when the phone can't. Other links to files show their label.
 */
export const MarkdownLinkContext = createContext<((href: string) => (() => void) | undefined) | null>(null);

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)\s]+\))/g;

function Inline({ text, t, style }: { text: string; t: Theme; style?: object }) {
  const onImage = useContext(MarkdownImageContext);
  const openerFor = useContext(MarkdownLinkContext);
  const tr = useT();
  const parts = text.split(INLINE).filter((p) => p !== '');
  const nodes: ReactNode[] = parts.map((part, i) => {
    const image = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(part);
    if (image) {
      const label = image[1]?.trim() || image[2]!.split('/').pop() || tr('markdown.image');
      return onImage ? (
        <Text key={i} style={{ color: t.accent }} onPress={() => onImage(image[2]!)}>
          {tr('markdown.viewImage', { label })}
        </Text>
      ) : (
        <Text key={i} style={{ color: t.muted }}>
          {tr('markdown.imageLabel', { label })}
        </Text>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <Text key={i} style={{ fontWeight: '700' }}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <Text key={i} style={[styles.inlineCode, { backgroundColor: t.code, color: t.text }]}>
          {part.slice(1, -1)}
        </Text>
      );
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link && /^https?:\/\//.test(link[2]!)) {
      return (
        <Text key={i} style={{ color: t.accent }} onPress={() => void Linking.openURL(link[2]!)}>
          {link[1]}
        </Text>
      );
    }
    const opener = link ? openerFor?.(link[2]!) : undefined;
    if (link && opener) {
      return (
        <Text key={i} style={{ color: t.accent }} onPress={opener}>
          {link[1]}
        </Text>
      );
    }
    if (link) {
      // Another file on the Mac (file://, a relative path): name it; the phone can't open it.
      return (
        <Text key={i} style={[styles.inlineCode, { backgroundColor: t.code, color: t.text }]}>
          {link[1]}
        </Text>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
  return (
    <Text selectable style={[styles.body, { color: t.text }, style]}>
      {nodes}
    </Text>
  );
}

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const t = useTheme();
  const blocks = parseBlocks(text);
  return (
    <View style={styles.wrap}>
      {blocks.map((block, i) => {
        switch (block.kind) {
          case 'heading':
            return <Inline key={i} t={t} text={block.text} style={[styles.heading, { fontSize: block.level <= 1 ? 19 : block.level === 2 ? 17 : 16 }]} />;
          case 'code':
            return (
              <ScrollView key={i} horizontal style={[styles.codeBox, { backgroundColor: t.code }]} contentContainerStyle={{ padding: 10 }}>
                <Text selectable style={[styles.code, { color: t.text }]}>
                  {block.text}
                </Text>
              </ScrollView>
            );
          case 'table':
            return (
              <ScrollView key={i} horizontal style={[styles.codeBox, { backgroundColor: t.code }]} contentContainerStyle={{ padding: 10 }}>
                <Text selectable style={[styles.code, { color: t.text }]}>
                  {block.text}
                </Text>
              </ScrollView>
            );
          case 'list':
            return (
              <View key={i} style={{ gap: 3 }}>
                {block.items.map((item, j) => (
                  <View key={j} style={[styles.item, { paddingLeft: item.depth * 14 }]}>
                    <Text style={[styles.body, styles.marker, { color: t.muted }]}>{item.marker}</Text>
                    <View style={{ flex: 1 }}>
                      <Inline t={t} text={item.text} />
                    </View>
                  </View>
                ))}
              </View>
            );
          case 'quote':
            return (
              <View key={i} style={[styles.quote, { borderColor: t.line }]}>
                <Inline t={t} text={block.text} style={{ color: t.muted }} />
              </View>
            );
          case 'rule':
            return <View key={i} style={[styles.rule, { backgroundColor: t.line }]} />;
          case 'para':
            return <Inline key={i} t={t} text={block.text} />;
        }
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  body: { fontSize: 15, lineHeight: 22 },
  heading: { fontWeight: '700', lineHeight: 24 },
  inlineCode: { fontFamily: mono, fontSize: 13 },
  codeBox: { borderRadius: 8, maxHeight: 360 },
  code: { fontFamily: mono, fontSize: 12.5, lineHeight: 18 },
  item: { flexDirection: 'row', gap: 6 },
  marker: { minWidth: 14 },
  quote: { borderLeftWidth: 3, paddingLeft: 10 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
});
