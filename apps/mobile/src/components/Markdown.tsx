/**
 * Markdown for agent replies and documents: headings, paragraphs, lists (with task boxes), quotes,
 * fenced code (language label, copy, horizontal scroll), tables, and inline **bold**, *italic*,
 * `code`, [links](url) and ![images](src). Enough for what coding agents write; no dependency.
 */
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { AppWindow, Check, ChevronRight, Copy, Image as ImageIcon } from 'lucide-react-native';
import { createContext, Fragment, memo, useContext, useState, type ReactNode } from 'react';
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useT } from '../i18n';
import { parseBlocks, splitTableRow } from '../markdown-parse';
import { mono, radius, space, useTheme, type Theme } from '../theme';
import { parseVisualHref } from '../visual-document';
import { ImageThumb } from './Images';

/** The session whose files relative image paths and file links refer to (images load from the Mac). */
export const MarkdownSessionContext = createContext<string | null>(null);

/**
 * Screens that can open a linked file on the Mac (an Antigravity artifact) provide this: it returns
 * how to open `href`, or undefined when the phone can't. Other links to files show their label.
 */
export const MarkdownLinkContext = createContext<((href: string) => (() => void) | undefined) | null>(null);

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*\*|~~[^~]+~~)/g;
const IMAGE_ONLY = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/;
/** A paragraph that is only a link to an Orca chat visual (the Mac writes one after each visual). */
const VISUAL_ONLY = /^\s*\[([^\]]+)\]\((agent-relay-visual:[^)\s]+)\)\s*$/;

function openVisual(sessionId: string, visual: { file: string; title?: string }) {
  router.push({ pathname: '/visual', params: { id: sessionId, file: visual.file, ...(visual.title ? { title: visual.title } : {}) } });
}

/** Opens the page an Orca reply shows inline on the desktop. */
function VisualButton({ label, href, look }: { label: string; href: string; look: Look }) {
  const sessionId = useContext(MarkdownSessionContext);
  const visual = parseVisualHref(href);
  const { t } = look;
  if (!sessionId || !visual) return <Text style={{ color: t.muted, fontSize: look.size }}>{label}</Text>;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => openVisual(sessionId, visual)}
      style={({ pressed }) => [styles.visual, { borderColor: t.line, backgroundColor: pressed ? t.pressed : t.raised }]}
    >
      <AppWindow size={18} color={t.accent} />
      <Text style={{ flex: 1, color: t.text, fontSize: look.size - 1, fontWeight: '600' }} numberOfLines={1}>
        {label}
      </Text>
      <ChevronRight size={18} color={t.muted} />
    </Pressable>
  );
}

interface Look {
  t: Theme;
  size: number;
  lineHeight: number;
  color: string;
}

/** Inline spans; **bold**, *italic* and ~~strike~~ may contain other spans (`code`, links). */
function useInlineNodes(look: Look) {
  const openerFor = useContext(MarkdownLinkContext);
  const sessionId = useContext(MarkdownSessionContext);
  const tr = useT();
  const { t } = look;
  const codeStyle = [styles.inlineCode, { backgroundColor: t.code, color: t.text, fontSize: look.size - 2 }];
  const render = (text: string, prefix: string): ReactNode[] =>
    text
      .split(INLINE)
      .filter((p) => p !== '')
      .map((part, i) => {
        const key = `${prefix}${i}`;
        const image = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(part);
        if (image) {
          const label = image[1]?.trim() || image[2]!.split('/').pop() || tr('markdown.image');
          return (
            <Text key={key} style={{ color: t.muted }}>
              {tr('markdown.imageLabel', { label })}
            </Text>
          );
        }
        if (((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) && part.length > 4) {
          return (
            <Text key={key} style={{ fontWeight: '700' }}>
              {render(part.slice(2, -2), `${key}.`)}
            </Text>
          );
        }
        if (part.startsWith('~~') && part.endsWith('~~') && part.length > 4) {
          return (
            <Text key={key} style={{ textDecorationLine: 'line-through' }}>
              {render(part.slice(2, -2), `${key}.`)}
            </Text>
          );
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return <Text key={key} style={codeStyle}>{` ${part.slice(1, -1)} `}</Text>;
        }
        if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
          return (
            <Text key={key} style={{ fontStyle: 'italic' }}>
              {render(part.slice(1, -1), `${key}.`)}
            </Text>
          );
        }
        const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
        const visual = link && sessionId ? parseVisualHref(link[2]!) : undefined;
        if (visual) {
          return (
            <Text key={key} style={{ color: t.accent }} onPress={() => openVisual(sessionId!, visual)}>
              {render(link![1]!, `${key}.`)}
            </Text>
          );
        }
        if (link && /^https?:\/\//.test(link[2]!)) {
          return (
            <Text key={key} style={{ color: t.accent }} onPress={() => void Linking.openURL(link[2]!)}>
              {render(link[1]!, `${key}.`)}
            </Text>
          );
        }
        const opener = link ? openerFor?.(link[2]!) : undefined;
        if (link && opener) {
          return (
            <Text key={key} style={{ color: t.accent }} onPress={opener}>
              {render(link[1]!, `${key}.`)}
            </Text>
          );
        }
        // Another file on the Mac (file://, a relative path): name it; the phone can't open it.
        if (link) return <Text key={key} style={codeStyle}>{` ${link[1]} `}</Text>;
        return <Fragment key={key}>{part}</Fragment>;
      });
  return render;
}

function Inline({ text, look, style }: { text: string; look: Look; style?: object }) {
  const render = useInlineNodes(look);
  return (
    <Text selectable style={[{ fontSize: look.size, lineHeight: look.lineHeight, color: look.color }, style]}>
      {render(text, '')}
    </Text>
  );
}

function CodeBlock({ lang, code, t }: { lang: string; code: string; t: Theme }) {
  const tr = useT();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1_500);
  };
  return (
    <View style={[styles.codeBox, { backgroundColor: t.code, borderColor: t.line }]}>
      <View style={[styles.codeHeader, { borderBottomColor: t.line }]}>
        <Text style={[styles.codeLang, { color: t.muted }]}>{lang || tr('markdown.code')}</Text>
        <Pressable onPress={() => void copy()} hitSlop={10} accessibilityRole="button" accessibilityLabel={tr('common.copy')}>
          {copied ? <Check size={15} color={t.ok} /> : <Copy size={15} color={t.muted} />}
        </Pressable>
      </View>
      <ScrollView horizontal contentContainerStyle={{ padding: space.md }} showsHorizontalScrollIndicator={false}>
        <Text selectable style={[styles.code, { color: t.text }]}>
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

/** Visible length of a cell (Markdown markers dropped; CJK counts double). */
function cellWidth(text: string, size: number): number {
  const plain = text.replace(/[*_`~]|\[([^\]]*)\]\([^)]*\)/g, '$1');
  let units = 0;
  for (const ch of plain) units += /[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 2 : 1;
  return Math.min(280, Math.max(64, Math.round(units * size * 0.56) + 24));
}

function Table({ text, look }: { text: string; look: Look }) {
  const { t } = look;
  const rows = text.split('\n').map(splitTableRow);
  const columns = Math.max(...rows.map((r) => r.length));
  const widths = Array.from({ length: columns }, (_, c) => Math.max(...rows.map((r) => cellWidth(r[c] ?? '', look.size - 1))));
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.table, { borderColor: t.line }]}>
      <View>
        {rows.map((cells, r) => (
          <View key={r} style={[styles.tableRow, { borderTopColor: t.line, borderTopWidth: r ? StyleSheet.hairlineWidth : 0, backgroundColor: r === 0 ? t.code : 'transparent' }]}>
            {widths.map((width, c) => (
              <View key={c} style={[styles.tableCell, { width, borderLeftColor: t.line, borderLeftWidth: c ? StyleSheet.hairlineWidth : 0 }]}>
                <Inline text={cells[c] ?? ''} look={{ ...look, size: look.size - 1, lineHeight: look.lineHeight - 2 }} style={r === 0 ? { fontWeight: '600' } : undefined} />
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

/** A remote image loads only when asked (privacy, and it may not be reachable from the phone). */
function RemoteImage({ src, alt, t }: { src: string; alt: string; t: Theme }) {
  const tr = useT();
  const [load, setLoad] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  if (!load) {
    let host = src;
    try {
      host = new URL(src).host;
    } catch {
      // keep the whole URL
    }
    return (
      <Pressable onPress={() => setLoad(true)} style={[styles.remote, { backgroundColor: t.code, borderColor: t.line }]} accessibilityRole="button">
        <ImageIcon size={16} color={t.muted} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.text, fontSize: 14 }} numberOfLines={1}>
            {alt || tr('markdown.image')}
          </Text>
          <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>
            {host}
          </Text>
        </View>
        <Text style={{ color: t.accent, fontSize: 14, fontWeight: '600' }}>{tr('markdown.loadImage')}</Text>
      </Pressable>
    );
  }
  return (
    <Image
      source={{ uri: src }}
      onLoad={(e) => setSize({ w: e.nativeEvent.source.width, h: e.nativeEvent.source.height })}
      style={[styles.remoteImage, { aspectRatio: size ? size.w / size.h : 1.6, backgroundColor: t.code }]}
      resizeMode="contain"
      accessibilityLabel={alt}
    />
  );
}

function BlockImage({ src, alt, look }: { src: string; alt: string; look: Look }) {
  const sessionId = useContext(MarkdownSessionContext);
  const tr = useT();
  if (/^https?:\/\//i.test(src)) return <RemoteImage src={src} alt={alt} t={look.t} />;
  if (/^data:image\//i.test(src)) return <Image source={{ uri: src }} style={[styles.remoteImage, { aspectRatio: 1.6 }]} resizeMode="contain" accessibilityLabel={alt} />;
  if (sessionId) {
    const ref = { path: src };
    return <ImageThumb sessionId={sessionId} image={ref} gallery={[ref]} index={0} max={280} label={alt} />;
  }
  return <Text style={{ color: look.t.muted, fontSize: look.size }}>{tr('markdown.imageLabel', { label: alt || src.split('/').pop() || '' })}</Text>;
}

export const Markdown = memo(function Markdown({ text, size = 'chat', faint }: { text: string; size?: 'chat' | 'body' | 'small'; faint?: boolean }) {
  const t = useTheme();
  const base = size === 'chat' ? { size: 16, lineHeight: 24 } : size === 'body' ? { size: 15, lineHeight: 22 } : { size: 13, lineHeight: 19 };
  const look: Look = { t, ...base, color: faint ? t.muted : t.text };
  const blocks = parseBlocks(text);
  return (
    <View style={styles.wrap}>
      {blocks.map((block, i) => {
        switch (block.kind) {
          case 'heading':
            return (
              <Inline
                key={i}
                look={look}
                text={block.text}
                style={{ fontWeight: '700', fontSize: look.size + (block.level <= 1 ? 4 : block.level === 2 ? 2 : 0), lineHeight: look.lineHeight + 4, marginTop: i ? 4 : 0 }}
              />
            );
          case 'code':
            return <CodeBlock key={i} lang={block.lang} code={block.text} t={t} />;
          case 'table':
            return <Table key={i} text={block.text} look={look} />;
          case 'list':
            return (
              <View key={i} style={{ gap: 4 }}>
                {block.items.map((item, j) => (
                  <View key={j} style={[styles.item, { paddingLeft: item.depth * 16 }]}>
                    <Text style={{ fontSize: look.size, lineHeight: look.lineHeight, color: t.muted, minWidth: 16 }}>{item.marker}</Text>
                    <View style={{ flex: 1 }}>
                      <Inline look={look} text={item.text} />
                    </View>
                  </View>
                ))}
              </View>
            );
          case 'quote':
            return (
              <View key={i} style={[styles.quote, { borderColor: t.line }]}>
                <Inline look={{ ...look, color: t.secondary }} text={block.text} />
              </View>
            );
          case 'rule':
            return <View key={i} style={[styles.rule, { backgroundColor: t.line }]} />;
          case 'para': {
            const image = IMAGE_ONLY.exec(block.text);
            if (image) return <BlockImage key={i} src={image[2]!} alt={image[1] ?? ''} look={look} />;
            const visual = VISUAL_ONLY.exec(block.text);
            if (visual) return <VisualButton key={i} label={visual[1]!} href={visual[2]!} look={look} />;
            return <Inline key={i} look={look} text={block.text} />;
          }
        }
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  inlineCode: { fontFamily: mono },
  codeBox: { borderRadius: radius.control, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', borderCurve: 'continuous' },
  codeHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.md, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  codeLang: { fontSize: 12, fontFamily: mono },
  code: { fontFamily: mono, fontSize: 13, lineHeight: 19 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.control, borderCurve: 'continuous' },
  tableRow: { flexDirection: 'row' },
  tableCell: { paddingHorizontal: 10, paddingVertical: 7 },
  item: { flexDirection: 'row', gap: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: space.md },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  remote: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.control, borderWidth: StyleSheet.hairlineWidth },
  remoteImage: { width: '100%', maxHeight: 360, borderRadius: radius.control },
  visual: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingVertical: 10, borderRadius: radius.control, borderWidth: StyleSheet.hairlineWidth, borderCurve: 'continuous', alignSelf: 'flex-start', maxWidth: '100%' },
});
