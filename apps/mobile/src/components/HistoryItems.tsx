import type { SessionEvent } from '@agent-relay/protocol';
import { memo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useT, type T } from '../i18n';
import { useTheme } from '../theme';
import type { HistoryItem } from '../history-items';
import { Markdown } from './Markdown';

export { toItems, type HistoryItem } from '../history-items';

function toolSummaryLine(events: SessionEvent[], t: T): string {
  const calls = events.filter((e) => e.kind === 'tool_call');
  const counts = new Map<string, number>();
  for (const e of calls) counts.set(e.tool?.name ?? 'tool', (counts.get(e.tool?.name ?? 'tool') ?? 0) + 1);
  const names = [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(t('history.toolsSeparator'));
  const failed = events.filter((e) => e.kind === 'tool_result' && e.tool?.state === 'error').length;
  const count = calls.length || events.length;
  const line = names ? t('history.toolsNamed', { count, names }) : t('history.tools', { count });
  return failed ? line + t('history.toolsFailed', { count: failed }) : line;
}

function formatTime(ts: number, t: T): string {
  const d = new Date(ts);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === now.toDateString() ? hm : t('history.date', { month: d.getMonth() + 1, day: d.getDate(), time: hm });
}

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

export const HistoryRow = memo(function HistoryRow({ item }: { item: HistoryItem }) {
  const t = useTheme();
  const tr = useT();
  const [open, setOpen] = useState(false);

  switch (item.type) {
    case 'time':
      return <Text style={[styles.time, { color: t.faint }]}>{formatTime(item.ts, tr)}</Text>;
    case 'user':
      return (
        <View style={styles.userWrap}>
          <View style={[styles.userBubble, { backgroundColor: t.userBubble }]}>
            <Text selectable style={[styles.body, { color: t.userText }]}>
              {item.text}
            </Text>
          </View>
        </View>
      );
    case 'assistant':
      return (
        <View style={styles.block}>
          <Markdown text={item.text} />
        </View>
      );
    case 'error':
      return (
        <View style={[styles.note, { backgroundColor: t.badSoft }]}>
          <Text selectable style={[styles.small, { color: t.bad }]}>
            {item.text}
          </Text>
        </View>
      );
    case 'system':
      return (
        <Pressable onPress={() => setOpen((v) => !v)} style={[styles.note, { backgroundColor: t.code }]}>
          <Text selectable style={[styles.small, { color: t.muted }]} numberOfLines={open ? undefined : 2}>
            {item.text}
          </Text>
        </Pressable>
      );
    case 'tools': {
      const failed = item.events.some((e) => e.kind === 'tool_result' && e.tool?.state === 'error');
      return (
        <Pressable
          onPress={() => setOpen((v) => !v)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          style={[styles.tools, { borderColor: failed ? t.bad : t.line }]}
        >
          <Text style={[styles.small, { color: failed ? t.bad : t.muted }]}>
            {open ? '▾' : '▸'} {toolSummaryLine(item.events, tr)}
          </Text>
          {open
            ? item.events.map((e, i) =>
                e.kind === 'tool_call' ? (
                  <Text key={i} selectable style={[styles.toolLine, { color: t.text }]} numberOfLines={4}>
                    {`· ${e.tool?.name ?? 'tool'}${e.tool?.summary ? `  ${e.tool.summary}` : e.tool?.state ? tr('history.toolState', { state: e.tool.state }) : ''}`}
                  </Text>
                ) : (
                  <Text
                    key={i}
                    selectable
                    style={[styles.toolLine, { color: e.tool?.state === 'error' ? t.bad : t.faint }]}
                    numberOfLines={e.tool?.state === 'error' ? 8 : 3}
                  >
                    {`  ↳ ${e.text ?? e.tool?.state ?? ''}`}
                  </Text>
                ),
              )
            : null}
        </Pressable>
      );
    }
  }
});

const styles = StyleSheet.create({
  time: { textAlign: 'center', fontSize: 12, marginVertical: 8 },
  userWrap: { alignItems: 'flex-end', paddingHorizontal: 16, marginVertical: 6 },
  userBubble: { maxWidth: '85%', borderRadius: 16, borderBottomRightRadius: 4, paddingHorizontal: 12, paddingVertical: 8 },
  block: { paddingHorizontal: 16, marginVertical: 6 },
  body: { fontSize: 15, lineHeight: 22 },
  note: { marginHorizontal: 16, marginVertical: 4, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  small: { fontSize: 13, lineHeight: 18 },
  tools: {
    marginHorizontal: 16,
    marginVertical: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  toolLine: { fontSize: 12, lineHeight: 17, fontFamily: mono },
});
