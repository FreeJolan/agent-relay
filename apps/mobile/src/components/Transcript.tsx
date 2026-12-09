/**
 * The rows of a conversation (see src/transcript.ts for what becomes a row). Folded by default the
 * way Orca's desktop chat is: tool runs show a one-line summary, reasoning shows "Thought for 4s",
 * edits show "Edited a.ts +3 −1"; a tap opens each.
 */
import type { EventImage, SessionEvent, ToolDetail } from '@agent-relay/protocol';
import * as Clipboard from 'expo-clipboard';
import {
  Bot,
  Brain,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  CircleExclamationPoint,
  ClipboardList,
  Clock,
  Copy,
  Eye,
  FileDiff,
  Folder,
  Globe,
  ListChecks,
  MessageCircleQuestionMark,
  Minimize2,
  OctagonX,
  Pencil,
  Plug,
  Search,
  SquareTerminal,
  TriangleExclamationPoint,
  Wrench,
  type LucideIcon,
} from 'lucide-react-native';
import { router } from 'expo-router';
import { createContext, memo, useContext, useEffect, useState } from 'react';
import { ActivityIndicator, Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { haptic } from '../haptics';
import { useT, type T } from '../i18n';
import { useNow } from '../relay/RelayProvider';
import { mono, radius, space, type, useTheme } from '../theme';
import {
  basename,
  formatDuration,
  itemFailed,
  runCategories,
  todoChanges,
  toolCategory,
  type ChangedFile,
  type OutgoingState,
  type Row,
  type RunItem,
  type ToolCategory,
} from '../transcript';
import { artifactRelativePath } from '../artifact-path';
import { ImageStrip, LocalImageStrip } from './Images';
import { Markdown } from './Markdown';
import { useToast } from './Toast';

export interface TranscriptInfo {
  sessionId: string;
  /** Agent name for labels ("Claude asked"). */
  agent: string;
  /** Workspace folder name, to show changed files relative to it. */
  project?: string;
  /** Previous task list for each TodoWrite call (by call event key), to show only what changed. */
  previousTodos: ReadonlyMap<string, { text: string; status: string }[]>;
}

export const TranscriptContext = createContext<TranscriptInfo>({ sessionId: '', agent: '', previousTodos: new Map() });

/** What can be done with a message the phone failed to send. */
export interface OutgoingActions {
  retry(id: string): void;
  /** Back into the message box, to change it. */
  edit(id: string): void;
  discard(id: string): void;
}

export const OutgoingActionsContext = createContext<OutgoingActions | null>(null);

const ICON: Record<ToolCategory, LucideIcon> = {
  read: Eye,
  search: Search,
  list: Folder,
  shell: SquareTerminal,
  edit: Pencil,
  web: Globe,
  mcp: Plug,
  agent: Bot,
  todos: ListChecks,
  other: Wrench,
};

const OUTPUT_LINES = 12;
const TASK_STATE: Record<string, 'pending' | 'inProgress' | 'completed' | 'deleted'> = {
  pending: 'pending',
  in_progress: 'inProgress',
  completed: 'completed',
  deleted: 'deleted',
};
const USER_FOLD_CHARS = 600;
const USER_FOLD_LINES = 8;

function oneLine(text: string, max = 80): string {
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

/** "Read 3 files, ran 2 commands, and edited 1 file"; a run with one call names that call. */
export function runSentence(items: RunItem[], tr: T): string {
  const calls = items.filter((i) => i.call || i.result);
  if (calls.length === 1) return toolLabel(calls[0]!, tr).text;
  const parts = runCategories(items).map(({ category, count }) => tr(`chat.cat.${category}`, { count }));
  if (!parts.length) return tr('chat.cat.other', { count: items.length });
  let sentence: string;
  if (parts.length === 1) sentence = parts[0]!;
  else if (parts.length === 2) sentence = tr('chat.and2', { a: parts[0]!, b: parts[1]! });
  else sentence = tr('chat.andMany', { list: parts.slice(0, -1).join(tr('chat.listSep')), last: parts.at(-1)! });
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** One line for a tool call: "Read a.ts", "$ npm test", "Searched the web for expo". */
function toolLabel(item: RunItem, tr: T): { icon: LucideIcon; text: string; mono?: boolean } {
  const call = item.call?.tool;
  const name = call?.name ?? item.result?.tool?.name ?? 'tool';
  const detail = call?.detail;
  const category = toolCategory(name, detail);
  const failed = itemFailed(item);
  const icon = ICON[category];
  const summary = call?.summary ? oneLine(call.summary) : '';
  switch (detail?.kind) {
    case 'shell':
      return { icon, text: oneLine(detail.command), mono: true };
    case 'read':
      return { icon, text: tr(failed ? 'chat.tool.readFailed' : 'chat.tool.read', { target: basename(detail.path) }) };
    case 'search':
      return { icon, text: tr('chat.tool.search', { target: oneLine(detail.pattern, 60) }) };
    case 'edit':
      return { icon, text: tr(detail.write ? 'chat.tool.write' : 'chat.tool.edit', { target: basename(detail.path) }) };
    case 'web':
      return detail.query ? { icon, text: tr('chat.tool.webSearch', { target: oneLine(detail.query, 60) }) } : { icon, text: tr('chat.tool.fetch', { target: shortUrl(detail.url ?? '') }) };
    case 'agent':
      return { icon, text: tr('chat.tool.agent', { target: oneLine(detail.description, 70) }) };
    case 'todos': {
      const done = detail.items.filter((i) => i.status === 'completed').length;
      return { icon, text: tr('chat.tool.tasks', { done, total: detail.items.length }) };
    }
    case 'mcp':
      return { icon, text: `${detail.server.replace(/_/g, ' ')} / ${detail.tool.replace(/_/g, ' ')}${detail.arg ? `  ${oneLine(detail.arg, 50)}` : ''}` };
    case 'task':
      return {
        icon: ListChecks,
        text:
          detail.op === 'create'
            ? tr('chat.task.create', { subject: oneLine(detail.subject ?? '', 70) })
            : detail.op === 'update'
              ? detail.status
                ? tr('chat.task.status', { id: detail.taskId ?? '?', status: tr(`chat.task.state.${TASK_STATE[detail.status] ?? 'other'}`) })
                : tr('chat.task.update', { id: detail.taskId ?? '?' })
              : detail.op === 'list'
                ? tr('chat.task.list')
                : tr('chat.task.get', { id: detail.taskId ?? '?' }),
      };
  }
  if (category === 'shell' && summary) return { icon, text: summary, mono: true };
  return { icon, text: summary ? `${name}  ${summary}` : name };
}

function OutputBox({ text, truncated, error }: { text: string; truncated?: boolean; error?: boolean }) {
  const t = useTheme();
  const tr = useT();
  const lines = text.split('\n');
  const long = lines.length > OUTPUT_LINES;
  const [all, setAll] = useState(false);
  return (
    <View style={[styles.output, { backgroundColor: t.code, borderColor: t.line }]}>
      <Text selectable style={[type.code, { color: error ? t.bad : t.secondary, fontSize: 12, lineHeight: 17 }]}>
        {long && !all ? lines.slice(0, OUTPUT_LINES).join('\n') : text}
      </Text>
      {long ? (
        <Text style={[type.meta, styles.more, { color: t.accent }]} onPress={() => setAll((v) => !v)}>
          {all ? tr('chat.showLess') : tr('chat.showMore', { count: lines.length - OUTPUT_LINES })}
        </Text>
      ) : null}
      {truncated && (!long || all) ? <Text style={[type.meta, { color: t.muted, marginTop: space.xs }]}>{tr('chat.outputTruncated')}</Text> : null}
    </View>
  );
}

export function DiffView({ diff }: { diff: string }) {
  const t = useTheme();
  return (
    <View style={[styles.diff, { borderColor: t.line, backgroundColor: t.bg }]}>
      {diff.split('\n').map((line, i) => {
        if (line === '@@') return <Text key={i} style={[styles.diffGap, { color: t.faint, backgroundColor: t.code }]}>⋯</Text>;
        const kind = line[0];
        const bg = kind === '+' ? t.diffAdd : kind === '-' ? t.diffDel : 'transparent';
        const fg = kind === '+' ? t.diffAddText : kind === '-' ? t.diffDelText : t.secondary;
        return (
          <Text key={i} selectable style={[styles.diffLine, { backgroundColor: bg, color: fg }]}>
            {`${kind === '+' || kind === '-' ? kind : ' '} ${line.slice(1)}`}
          </Text>
        );
      })}
    </View>
  );
}

function TaskList({ items }: { items: { text: string; status: string; active?: string }[] }) {
  const t = useTheme();
  return (
    <View style={{ gap: 6 }}>
      {items.map((item, i) => {
        const Icon = item.status === 'completed' ? CircleCheck : item.status === 'in_progress' ? CircleDot : Circle;
        const color = item.status === 'completed' ? t.ok : item.status === 'in_progress' ? t.warn : t.faint;
        return (
          <View key={i} style={styles.task}>
            <Icon size={15} color={color} strokeWidth={2.2} style={{ marginTop: 2 }} />
            <Text
              style={[
                type.small,
                {
                  flex: 1,
                  color: item.status === 'completed' ? t.muted : t.text,
                  fontWeight: item.status === 'in_progress' ? '600' : '400',
                  textDecorationLine: item.status === 'completed' ? 'line-through' : 'none',
                },
              ]}
            >
              {item.status === 'in_progress' && item.active ? item.active : item.text}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function Todos({ item, detail }: { item: RunItem; detail: Extract<ToolDetail, { kind: 'todos' }> }) {
  const t = useTheme();
  const tr = useT();
  const { previousTodos } = useContext(TranscriptContext);
  const before = previousTodos.get(item.key);
  const [full, setFull] = useState(!before);
  const changes = before ? todoChanges(before, detail.items) : [];
  return (
    <View style={{ gap: space.sm }}>
      {before ? (
        changes.length ? (
          changes.map((c, i) => (
            <Text key={i} style={[type.small, { color: t.secondary }]}>
              {tr(`chat.todo.${c.kind}`, { text: c.text })}
            </Text>
          ))
        ) : (
          <Text style={[type.small, { color: t.muted }]}>{tr('chat.todo.unchanged')}</Text>
        )
      ) : null}
      {before ? (
        <Text style={[type.meta, { color: t.accent }]} onPress={() => setFull((v) => !v)}>
          {full ? tr('chat.todo.hideList') : tr('chat.todo.fullList')}
        </Text>
      ) : null}
      {full ? <TaskList items={detail.items} /> : null}
    </View>
  );
}

/** What an opened tool line shows: the full command, the output, the diff, the task list. */
function ToolBody({ item }: { item: RunItem }) {
  const t = useTheme();
  const { sessionId } = useContext(TranscriptContext);
  const detail = item.call?.tool?.detail;
  const result = item.result;
  const failed = itemFailed(item);
  return (
    <View style={styles.toolBody}>
      {detail?.kind === 'shell' && (detail.command.includes('\n') || detail.command.length > 80) ? (
        <View style={[styles.output, { backgroundColor: t.code, borderColor: t.line }]}>
          <Text selectable style={[type.code, { color: t.text, fontSize: 12, lineHeight: 17 }]}>
            {detail.command}
          </Text>
        </View>
      ) : null}
      {detail?.kind === 'edit' ? <DiffView diff={detail.diff} /> : null}
      {detail?.kind === 'todos' ? <Todos item={item} detail={detail} /> : null}
      {detail?.kind === 'plan' ? <Markdown text={detail.plan} size="body" /> : null}
      {result?.text && detail?.kind !== 'edit' && detail?.kind !== 'todos' ? (
        <OutputBox text={result.text} truncated={result.tool?.truncated === true} error={failed} />
      ) : null}
      {detail?.kind === 'edit' && failed && result?.text ? <OutputBox text={result.text} error /> : null}
      {result?.images?.length ? <ImageStrip sessionId={sessionId} images={result.images} /> : null}
    </View>
  );
}

function hasBody(item: RunItem): boolean {
  const detail = item.call?.tool?.detail;
  return Boolean(
    item.result?.text ||
      item.result?.images?.length ||
      detail?.kind === 'edit' ||
      detail?.kind === 'todos' ||
      (detail?.kind === 'shell' && (detail.command.includes('\n') || detail.command.length > 80)),
  );
}

/** One tool call: icon + label (+ diff counts), tap to open. */
function ToolLine({ item, live, nested }: { item: RunItem; live?: boolean; nested?: boolean }) {
  const t = useTheme();
  const tr = useT();
  const [open, setOpen] = useState(false);
  const label = toolLabel(item, tr);
  const failed = itemFailed(item);
  const running = live && !item.result;
  const detail = item.call?.tool?.detail;
  const expandable = hasBody(item);
  const Icon = label.icon;
  return (
    <View style={nested ? null : styles.block}>
      <Pressable
        onPress={() => {
          if (!expandable) return;
          haptic.select();
          setOpen((v) => !v);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={styles.lineRow}
      >
        {running ? <ActivityIndicator size="small" style={styles.lineIcon} /> : <Icon size={15} color={failed ? t.bad : t.muted} strokeWidth={2} style={styles.lineIcon} />}
        <Text
          style={[label.mono ? [type.code, { fontSize: 13 }] : type.small, { flex: 1, color: failed ? t.bad : t.secondary }]}
          numberOfLines={open ? undefined : 2}
        >
          {label.text}
          {detail?.kind === 'edit' ? (
            <Text>
              {'  '}
              <Text style={{ color: t.diffAddText }}>+{detail.added}</Text> <Text style={{ color: t.diffDelText }}>−{detail.removed}</Text>
            </Text>
          ) : null}
        </Text>
        {expandable ? open ? <ChevronDown size={15} color={t.faint} /> : <ChevronRight size={15} color={t.faint} /> : null}
      </Pressable>
      {open ? <ToolBody item={item} /> : null}
    </View>
  );
}

function ThinkingLine({ item, nested }: { item: RunItem; nested?: boolean }) {
  const t = useTheme();
  const tr = useT();
  const [open, setOpen] = useState(false);
  const ms = item.durationMs;
  const label = ms && ms >= 1_000 ? tr('chat.thought', { time: formatDuration(ms) }) : tr('chat.thoughtNoTime');
  return (
    <View style={nested ? null : styles.block}>
      <Pressable onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.lineRow}>
        <Brain size={15} color={t.muted} strokeWidth={2} style={styles.lineIcon} />
        <Text style={[type.small, { flex: 1, color: t.muted }]}>{label}</Text>
        {open ? <ChevronDown size={15} color={t.faint} /> : <ChevronRight size={15} color={t.faint} />}
      </Pressable>
      {open && item.thinking?.text ? (
        <View style={styles.thinkingBody}>
          <Markdown text={item.thinking.text} size="small" faint />
        </View>
      ) : null}
    </View>
  );
}

function RunBlock({ items, live, images }: { items: RunItem[]; live: boolean; images: EventImage[] }) {
  const t = useTheme();
  const tr = useT();
  const { sessionId } = useContext(TranscriptContext);
  const [open, setOpen] = useState(false);
  const failed = items.filter(itemFailed).length;
  const categories = runCategories(items);
  const calls = items.filter((i) => i.call || i.result);
  const single = calls.length === 1 ? toolLabel(calls[0]!, tr) : undefined;
  const Icon = single?.icon ?? (categories.length === 1 ? ICON[categories[0]!.category] : Wrench);
  const latest = live ? [...items].reverse().find((i) => i.call && !i.result) : undefined;
  return (
    <View style={styles.block}>
      <Pressable
        onPress={() => {
          haptic.select();
          setOpen((v) => !v);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={styles.lineRow}
      >
        {live ? <ActivityIndicator size="small" style={styles.lineIcon} /> : <Icon size={15} color={t.muted} strokeWidth={2} style={styles.lineIcon} />}
        <Text style={[single?.mono ? [type.code, { fontSize: 13 }] : type.small, { flex: 1, color: t.secondary }]} numberOfLines={2}>
          {runSentence(items, tr)}
          {failed ? <Text style={{ color: t.bad }}>{` · ${tr('chat.failedCount', { count: failed })}`}</Text> : null}
        </Text>
        {open ? <ChevronDown size={15} color={t.faint} /> : <ChevronRight size={15} color={t.faint} />}
      </Pressable>
      {latest && !open ? (
        <Text style={[type.meta, { color: t.muted, marginLeft: 24 }]} numberOfLines={1}>
          {toolLabel(latest, tr).text}
        </Text>
      ) : null}
      {images.length && !open ? (
        <View style={{ marginLeft: 24, marginTop: space.sm }}>
          <ImageStrip sessionId={sessionId} images={images} max={160} />
        </View>
      ) : null}
      {open ? (
        <View style={[styles.runBody, { borderLeftColor: t.line }]}>
          {items.map((item) =>
            item.thinking ? <ThinkingLine key={item.key} item={item} nested /> : <ToolLine key={item.key} item={item} live={live} nested />,
          )}
        </View>
      ) : null}
    </View>
  );
}

/** Under a message the phone sent that history does not show yet: sending, queued, or failed (with what to do). */
function OutgoingStatus({ outgoing }: { outgoing: OutgoingState }) {
  const t = useTheme();
  const tr = useT();
  const actions = useContext(OutgoingActionsContext);
  if (outgoing.state === 'failed') {
    return (
      <View style={styles.outStatus} accessibilityLiveRegion="polite">
        <View style={styles.outLine}>
          <CircleExclamationPoint size={13} color={t.bad} />
          <Text style={[type.meta, { color: t.bad, flexShrink: 1 }]} numberOfLines={3}>
            {outgoing.error ?? tr('composer.sendFailed')}
          </Text>
        </View>
        {actions ? (
          <View style={[styles.outLine, styles.outActions]}>
            {(
              [
                ['retry', tr('common.retry')],
                ['edit', tr('outgoing.edit')],
                ['discard', tr('outgoing.discard')],
              ] as const
            ).map(([action, label]) => (
              <Pressable
                key={action}
                onPress={() => {
                  haptic.select();
                  actions[action](outgoing.id);
                }}
                hitSlop={8}
                accessibilityRole="button"
              >
                <Text style={[type.meta, { color: action === 'discard' ? t.muted : t.accent, fontWeight: '600' }]}>{label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    );
  }
  const label =
    outgoing.state === 'sending'
      ? outgoing.progress !== undefined && outgoing.progress < 1
        ? tr('outgoing.uploading', { percent: Math.round(outgoing.progress * 100) })
        : tr('outgoing.sending')
      : outgoing.delivery === 'system'
        ? tr('outgoing.system')
        : outgoing.placement === 'queued'
          ? tr('outgoing.queued')
          : outgoing.placement === 'steer'
            ? tr('outgoing.steered')
            : undefined;
  if (!label) return null;
  return (
    <View style={[styles.outStatus, styles.outLine]} accessibilityLiveRegion="polite">
      {outgoing.state === 'sending' ? <ActivityIndicator size="small" style={styles.outSpinner} /> : <Clock size={12} color={t.muted} />}
      <Text style={[type.meta, { color: t.muted }]}>{label}</Text>
    </View>
  );
}

function UserBubble({ text, images, outgoing, localImages }: { text?: string; images?: EventImage[]; outgoing?: OutgoingState; localImages?: { uri: string; width: number; height: number }[] }) {
  const t = useTheme();
  const tr = useT();
  const toast = useToast();
  const { sessionId } = useContext(TranscriptContext);
  // "[Image #1]" placeholders mean nothing next to the images themselves.
  const shown = images?.length || localImages?.length ? text?.replace(/\s*\[Image #\d+\]/g, '').trim() : text;
  const long = Boolean(shown && (shown.length > USER_FOLD_CHARS || shown.split('\n').length > USER_FOLD_LINES));
  const [all, setAll] = useState(false);
  // Not with the agent yet (or waiting behind the running turn): drawn lighter.
  const waiting = outgoing && outgoing.state !== 'failed' && (outgoing.state === 'sending' || outgoing.placement !== 'turn');
  return (
    <View style={styles.userWrap}>
      {localImages?.length ? (
        <View style={{ alignItems: 'flex-end', marginBottom: shown ? space.sm : 0, opacity: waiting ? 0.6 : 1 }}>
          <LocalImageStrip images={localImages} max={200} {...(outgoing?.state === 'sending' && outgoing.progress !== undefined ? { progress: outgoing.progress } : {})} />
        </View>
      ) : images?.length ? (
        <View style={{ alignItems: 'flex-end', marginBottom: shown ? space.sm : 0 }}>
          <ImageStrip sessionId={sessionId} images={images} max={200} />
        </View>
      ) : null}
      {shown ? (
        <Pressable
          onLongPress={async () => {
            haptic.press();
            await Clipboard.setStringAsync(shown);
            toast(tr('chat.copied'));
          }}
          style={[
            styles.userBubble,
            { backgroundColor: t.userBubble, borderColor: outgoing?.state === 'failed' ? t.bad : t.userBorder },
            waiting ? { opacity: 0.6 } : null,
          ]}
        >
          <Text selectable style={[type.chat, { color: t.userText }]} numberOfLines={long && !all ? USER_FOLD_LINES : undefined}>
            {shown}
          </Text>
          {long ? (
            <Text style={[type.small, { color: t.accent, marginTop: space.xs }]} onPress={() => setAll((v) => !v)}>
              {all ? tr('chat.showLess') : tr('chat.showFullMessage')}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
      {outgoing ? <OutgoingStatus outgoing={outgoing} /> : null}
    </View>
  );
}

function TurnBar({ row, onToggle }: { row: Extract<Row, { type: 'turn' }>; onToggle: (turn: string) => void }) {
  const t = useTheme();
  const tr = useT();
  const live = row.state === 'live' || row.state === 'waiting';
  // Only a turn in progress ticks.
  const now = useNow(live ? 1_000 : 3_600_000);
  const span = row.startedAt !== undefined ? (live ? Math.max(0, now - row.startedAt) : (row.endedAt ?? row.startedAt) - row.startedAt) : undefined;
  const time = span !== undefined ? formatDuration(Math.max(span, 1_000)) : undefined;
  const key = live ? 'working' : row.state === 'interrupted' ? 'interrupted' : row.state === 'failed' ? 'failed' : 'done';
  const label = time ? tr(`chat.turn.${key}`, { time }) : tr(`chat.turn.${key}NoTime`);
  const expandable = !live && row.folded > 0;
  const color = row.state === 'failed' ? t.bad : t.muted;
  return (
    <Pressable
      onPress={() => {
        if (!expandable) return;
        haptic.select();
        onToggle(row.turn);
      }}
      disabled={!expandable}
      accessibilityRole="button"
      accessibilityState={{ expanded: row.open }}
      style={[styles.turnBar, { borderBottomColor: t.line }]}
    >
      {row.state === 'live' ? <ActivityIndicator size="small" /> : null}
      <Text style={[type.meta, { color }]}>{label}</Text>
      {expandable ? row.open ? <ChevronDown size={14} color={t.faint} /> : <ChevronRight size={14} color={t.faint} /> : null}
    </Pressable>
  );
}

function AnswerMeta({ text, ts }: { text: string; ts?: number }) {
  const t = useTheme();
  const tr = useT();
  const toast = useToast();
  return (
    <View style={styles.meta}>
      <Pressable
        onPress={async () => {
          await Clipboard.setStringAsync(text);
          haptic.select();
          toast(tr('chat.copied'));
        }}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={tr('common.copy')}
        style={styles.metaButton}
      >
        <Copy size={15} color={t.muted} />
      </Pressable>
      {ts ? <Text style={[type.meta, { color: t.faint }]}>{new Date(ts).toLocaleTimeString(tr('meta.dateLocale'), { hour: '2-digit', minute: '2-digit' })}</Text> : null}
    </View>
  );
}

function AskRow({ item }: { item: RunItem }) {
  const t = useTheme();
  const tr = useT();
  const [open, setOpen] = useState(false);
  const detail = item.call?.tool?.detail;
  const questions = detail?.kind === 'question' ? detail.questions : [];
  const label =
    questions.length > 1 ? tr('chat.askMany', { count: questions.length }) : tr('chat.ask', { question: questions[0]?.question ?? item.call?.tool?.summary ?? '' });
  return (
    <View style={styles.block}>
      <Pressable onPress={() => setOpen((v) => !v)} style={styles.lineRow} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <MessageCircleQuestionMark size={15} color={t.attention} strokeWidth={2} style={styles.lineIcon} />
        <Text style={[type.small, { flex: 1, color: t.secondary }]} numberOfLines={open ? undefined : 2}>
          {label}
        </Text>
        {open ? <ChevronDown size={15} color={t.faint} /> : <ChevronRight size={15} color={t.faint} />}
      </Pressable>
      {open ? (
        <View style={[styles.toolBody, { gap: space.sm }]}>
          {questions.map((q, i) => (
            <View key={i} style={{ gap: 2 }}>
              <Text style={[type.small, { color: t.text, fontWeight: '600' }]}>{q.question}</Text>
              {q.options.length ? <Text style={[type.small, { color: t.muted }]}>{q.options.join(' · ')}</Text> : null}
            </View>
          ))}
          {item.result?.text ? <OutputBox text={item.result.text} error={itemFailed(item)} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function PlanRow({ item }: { item: RunItem }) {
  const t = useTheme();
  const tr = useT();
  const [open, setOpen] = useState(false);
  const detail = item.call?.tool?.detail;
  return (
    <View style={styles.block}>
      <Pressable onPress={() => setOpen((v) => !v)} style={styles.lineRow} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <ClipboardList size={15} color={t.muted} strokeWidth={2} style={styles.lineIcon} />
        <Text style={[type.small, { flex: 1, color: t.secondary }]}>{tr('chat.plan')}</Text>
        {open ? <ChevronDown size={15} color={t.faint} /> : <ChevronRight size={15} color={t.faint} />}
      </Pressable>
      {open ? (
        <View style={[styles.planBody, { backgroundColor: t.code, borderColor: t.line }]}>
          {detail?.kind === 'plan' ? <Markdown text={detail.plan} size="body" /> : null}
          {item.result?.text ? <Text style={[type.small, { color: itemFailed(item) ? t.bad : t.muted, marginTop: space.sm }]}>{oneLine(item.result.text, 300)}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

function NoticeRow({ notice, text }: { notice: 'compacted' | 'interrupted'; text?: string }) {
  const t = useTheme();
  const tr = useT();
  const Icon = notice === 'compacted' ? Minimize2 : OctagonX;
  const tokens = notice === 'compacted' && text && /^\d+$/.test(text) ? Number(text) : undefined;
  const label =
    notice === 'compacted'
      ? tokens
        ? tr('chat.notice.compactedTokens', { tokens: tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : tokens })
        : tr('chat.notice.compacted')
      : tr('chat.notice.interrupted');
  return (
    <View style={styles.notice}>
      <View style={[styles.noticeRule, { backgroundColor: t.line }]} />
      <Icon size={13} color={t.muted} />
      <Text style={[type.meta, { color: t.muted }]}>{label}</Text>
      <View style={[styles.noticeRule, { backgroundColor: t.line }]} />
    </View>
  );
}

function LiveRow({ row }: { row: Extract<Row, { type: 'live' }> }) {
  const t = useTheme();
  const tr = useT();
  const waiting = row.label.kind === 'waiting';
  const label =
    row.label.kind === 'thinking'
      ? tr('chat.live.thinking')
      : row.label.kind === 'tool'
        ? toolLabel(row.label.item, tr).text
        : waiting
          ? tr('chat.live.waiting')
          : tr('chat.live.working');
  return (
    <View style={[styles.block, styles.lineRow]} accessibilityLiveRegion="polite">
      {waiting ? (
        <MessageCircleQuestionMark size={15} color={t.attention} strokeWidth={2} style={styles.lineIcon} />
      ) : (
        <ActivityIndicator size="small" style={styles.lineIcon} />
      )}
      <Text style={[type.small, { flex: 1, color: waiting ? t.attention : t.muted }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const MAX_FILES = 20;

/** The files a finished turn changed; a tap opens the file's diff (or the artifact). */
function FilesRow({ files }: { files: ChangedFile[] }) {
  const t = useTheme();
  const tr = useT();
  const { sessionId, project } = useContext(TranscriptContext);
  const [all, setAll] = useState(false);
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const shown = all ? files : files.slice(0, MAX_FILES);
  const conversationId = sessionId.startsWith('antigravity:') ? sessionId.slice('antigravity:'.length) : undefined;
  const open = (path: string) => {
    if (conversationId) {
      const rel = artifactRelativePath(path, conversationId, '');
      if (rel) router.push({ pathname: '/file', params: { id: sessionId, path: rel } });
      return;
    }
    router.push({ pathname: '/file', params: { id: sessionId, path } });
  };
  return (
    <View style={[styles.files, { borderColor: t.line }]}>
      <View style={[styles.filesHead, { borderBottomColor: t.line }]}>
        <FileDiff size={15} color={t.muted} />
        <Text style={[type.small, { flex: 1, color: t.secondary }]}>{tr('chat.filesChanged', { count: files.length })}</Text>
        <Text style={[type.meta, { color: t.diffAddText }]}>+{added}</Text>
        <Text style={[type.meta, { color: t.diffDelText }]}>−{removed}</Text>
      </View>
      {shown.map((file) => (
        <Pressable key={file.path} onPress={() => open(file.path)} style={({ pressed }) => [styles.fileRow, pressed && { backgroundColor: t.pressed }]} accessibilityRole="button">
          <Text style={[type.small, { flex: 1, color: t.text }]} numberOfLines={1}>
            {basename(file.path)}
            <Text style={{ color: t.faint }}>{shortDir(file.path, project) ? `  ${shortDir(file.path, project)}` : ''}</Text>
          </Text>
          <Text style={[type.meta, { color: t.diffAddText }]}>+{file.added}</Text>
          <Text style={[type.meta, { color: t.diffDelText }]}>−{file.removed}</Text>
        </Pressable>
      ))}
      {files.length > MAX_FILES && !all ? (
        <Text style={[type.meta, styles.fileRow, { color: t.accent }]} onPress={() => setAll(true)}>
          {tr('chat.filesMore', { count: files.length - MAX_FILES })}
        </Text>
      ) : null}
    </View>
  );
}

/** The folder of a changed file: relative to the workspace when the path is inside it, else shortened. */
function shortDir(path: string, project?: string): string {
  // `project` is "repo · workspace"; the workspace folder is one of those names. Cut at the deepest match.
  let rel = path.replace(/^\/Users\/[^/]+/, '~');
  let best = -1;
  for (const name of (project ?? '').split(' · ').filter(Boolean)) {
    const marker = `/${name}/`;
    const at = path.lastIndexOf(marker);
    if (at > best) {
      best = at;
      rel = path.slice(at + marker.length);
    }
  }
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  return dir.length > 32 ? `…${dir.slice(-31)}` : dir;
}

export const TranscriptRow = memo(function TranscriptRow({ row, onToggleTurn }: { row: Row; onToggleTurn: (turn: string) => void }) {
  const t = useTheme();
  switch (row.type) {
    case 'user':
      return <UserBubble text={row.text} images={row.images} outgoing={row.outgoing} localImages={row.localImages} />;
    case 'turn':
      return <TurnBar row={row} onToggle={onToggleTurn} />;
    case 'prose':
      return (
        <View style={styles.prose}>
          <Markdown text={row.text} />
          {row.answer ? <AnswerMeta text={row.text} ts={row.ts} /> : null}
        </View>
      );
    case 'thinking':
      return <ThinkingLine item={row.item} />;
    case 'tool':
      return <ToolLine item={row.item} live={row.live} />;
    case 'run':
      return <RunBlock items={row.items} live={row.live} images={row.images} />;
    case 'ask':
      return <AskRow item={row.item} />;
    case 'plan':
      return <PlanRow item={row.item} />;
    case 'notice':
      return <NoticeRow notice={row.notice} text={row.text} />;
    case 'error':
      return (
        <View style={[styles.errorBox, { backgroundColor: t.badSoft }]}>
          <TriangleExclamationPoint size={15} color={t.bad} style={{ marginTop: 2 }} />
          <Text selectable style={[type.small, { flex: 1, color: t.bad }]}>
            {row.text}
          </Text>
        </View>
      );
    case 'system':
      return (
        <Text selectable style={[type.small, styles.system, { color: t.muted }]} numberOfLines={4}>
          {row.text}
        </Text>
      );
    case 'live':
      return <LiveRow row={row} />;
    case 'files':
      return <FilesRow files={row.files} />;
  }
});

/** Previous task list for each TodoWrite call (by event key), in transcript order. */
export function previousTodoLists(keyed: { key: string; event: SessionEvent }[]): Map<string, { text: string; status: string }[]> {
  const map = new Map<string, { text: string; status: string }[]>();
  let last: { text: string; status: string }[] | undefined;
  for (const { key, event } of keyed) {
    const detail = event.kind === 'tool_call' ? event.tool?.detail : undefined;
    if (detail?.kind !== 'todos') continue;
    if (last) map.set(key, last);
    last = detail.items;
  }
  return map;
}

/**
 * The conversation's shape while its history is on the way (a first visit; later ones show the
 * phone's copy at once): pinned to the bottom like the real thing, so the content takes its place
 * instead of jumping in.
 */
export function TranscriptSkeleton() {
  const t = useTheme();
  const tr = useT();
  const [pulse] = useState(() => new Animated.Value(0.55));
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.55, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  const line = (width: `${number}%`) => <View style={[styles.skeletonLine, { backgroundColor: t.raised, width }]} />;
  return (
    <Animated.View style={[styles.skeleton, { opacity: pulse }]} accessible accessibilityLabel={tr('session.loading')}>
      <View style={[styles.skeletonBubble, { backgroundColor: t.userBubble, width: '58%' }]} />
      <View style={styles.skeletonBlock}>
        {line('94%')}
        {line('88%')}
        {line('52%')}
      </View>
      <View style={[styles.skeletonBubble, { backgroundColor: t.userBubble, width: '40%' }]} />
      <View style={styles.skeletonBlock}>
        {line('90%')}
        {line('76%')}
        {line('84%')}
        {line('35%')}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  skeleton: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.lg },
  skeletonBubble: { alignSelf: 'flex-end', height: 40, borderRadius: radius.card },
  skeletonBlock: { gap: 10 },
  skeletonLine: { height: 12, borderRadius: 6 },
  block: { paddingHorizontal: space.lg, paddingVertical: 3 },
  lineRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, minHeight: 32, paddingVertical: 6 },
  lineIcon: { width: 16, marginTop: 1.5 },
  toolBody: { marginLeft: 24, marginBottom: space.sm, gap: space.sm },
  runBody: { marginLeft: 7, paddingLeft: 12, borderLeftWidth: StyleSheet.hairlineWidth, marginTop: 2, marginBottom: space.xs },
  output: { borderRadius: radius.control - 4, borderWidth: StyleSheet.hairlineWidth, padding: 10 },
  more: { marginTop: space.sm },
  diff: { borderRadius: radius.control - 4, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', paddingVertical: 4 },
  diffLine: { fontFamily: mono, fontSize: 12, lineHeight: 17, paddingHorizontal: 8 },
  diffGap: { fontFamily: mono, fontSize: 12, lineHeight: 17, textAlign: 'center' },
  task: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  thinkingBody: { marginLeft: 24, marginBottom: space.sm },
  userWrap: { alignItems: 'flex-end', paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xs },
  outStatus: { marginTop: 6, gap: 6, alignItems: 'flex-end', maxWidth: '88%' },
  outLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  outActions: { gap: space.lg },
  outSpinner: { transform: [{ scale: 0.7 }], width: 14, height: 14 },
  userBubble: { maxWidth: '88%', borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 9, borderCurve: 'continuous' },
  turnBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: space.lg,
    minHeight: 32,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    marginBottom: space.xs,
  },
  prose: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  meta: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.md },
  metaButton: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', marginLeft: -6 },
  planBody: { marginLeft: 24, marginBottom: space.sm, borderRadius: radius.control, borderWidth: StyleSheet.hairlineWidth, padding: space.md },
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.xl, paddingVertical: space.md },
  noticeRule: { flex: 1, height: StyleSheet.hairlineWidth },
  errorBox: { flexDirection: 'row', gap: space.sm, marginHorizontal: space.lg, marginVertical: space.xs, padding: space.md, borderRadius: radius.control },
  system: { paddingHorizontal: space.lg, paddingVertical: space.xs },
  files: { marginHorizontal: space.lg, marginTop: space.xs, marginBottom: space.sm, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.control, overflow: 'hidden' },
  filesHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingVertical: 9 },
});
