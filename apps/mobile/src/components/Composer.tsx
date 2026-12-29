import { MAX_IMAGES_PER_MESSAGE, MAX_MESSAGE_CHARS, type Session, type SessionOptions } from '@agent-relay/protocol';
import * as ImagePicker from 'expo-image-picker';
import {
  ArrowUp,
  Camera,
  Check,
  ChevronDown,
  ClipboardList,
  CornerDownRight,
  Image as ImageIcon,
  ListEnd,
  Minimize2,
  Plus,
  Search,
  Slash,
  Square,
  X,
} from 'lucide-react-native';
import { forwardRef, useImperativeHandle, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useKeyboardState } from 'react-native-keyboard-controller';
import { agentName } from '../format';
import { haptic } from '../haptics';
import { useT } from '../i18n';
import type { Draft } from '../relay/outbox';
import { newClientMsgId, useRelay } from '../relay/RelayProvider';
import { prepareImage, type PreparedImage } from '../relay/uploads';
import { radius, space, type, useTheme } from '../theme';
import { ActionSheet, Sheet, type SheetAction } from './Sheet';
import { useToast } from './Toast';

interface Attachment {
  key: string;
  uri: string;
  prepared?: PreparedImage;
  error?: boolean;
}

type Panel = 'add' | 'commands' | 'model' | 'effort' | 'modes' | null;

export interface ComposerHandle {
  /** Puts a message back in the box (a failed send, to change it). */
  restore(draft: Draft): void;
}

/**
 * Message box for a session the phone can write to: text, images, and the session's options (model,
 * effort, plan mode) as chips under the text. One round button: Send (↑), or Stop (■) while the agent
 * works and the box is empty. While Claude works, a send queues after the turn; hold Send to steer.
 * Send hands the message to the conversation at once (see relay/outbox.ts) and empties the box.
 */
export const Composer = forwardRef<
  ComposerHandle,
  {
    session: Session;
    /** The agent is at work, or about to be with a message just sent: a send waits for that turn. */
    busy: boolean;
    bottomInset: number;
    options?: SessionOptions;
    /** Options are on their way: hold their place so the row doesn't shift when they arrive. */
    optionsPending?: boolean;
    setOption: (key: 'model' | 'effort' | 'plan', value: string) => Promise<void>;
    /** A message was handed over (the screen shows the newest end). */
    onSent?: () => void;
  }
>(function Composer({ session, busy, bottomInset, options, optionsPending, setOption, onSent }, ref) {
  const t = useTheme();
  const tr = useT();
  const toast = useToast();
  const { act, connection, store, sendMessage } = useRelay();
  const { height } = useWindowDimensions();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [stopping, setStopping] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [commandFilter, setCommandFilter] = useState('');
  // With the keyboard up, the home-indicator inset is under the keyboard: drop it.
  const keyboardVisible = useKeyboardState((state) => state.isVisible);

  useImperativeHandle(
    ref,
    () => ({
      restore: (draft) => {
        setText((current) => (current.trim() ? `${draft.text}\n${current}` : draft.text));
        setAttachments((list) => [...draft.images.map((prepared) => ({ key: newClientMsgId(), uri: prepared.uri, prepared })), ...list].slice(0, MAX_IMAGES_PER_MESSAGE));
      },
    }),
    [],
  );

  const running = session.status === 'running';
  const canSteer = session.source === 'orca' ? busy : session.source === 'codex' && running;
  const canStop = running || (session.source === 'codex' && (session.status === 'waiting_desktop' || Boolean(session.pending)));
  // Orca can fall back to a steering message if its local RPC is unavailable.
  const hardStop = session.source !== 'orca' || Boolean(options && Object.keys(options).length);
  const online = connection.status === 'online';
  const trimmed = text.trim();
  const agent = agentName(session);
  const model = options?.models?.find((m) => m.id === options.model);
  // Orca lists efforts on the alias ("Opus") rather than on the full id ("Opus 5.5"): borrow the
  // alias's when the model itself lists none.
  const efforts = model?.efforts?.length
    ? model.efforts
    : model
      ? (options?.models?.find((m) => m.id !== model.id && m.efforts?.length && model.label.toLowerCase().startsWith(`${m.label.toLowerCase()} `))?.efforts ?? [])
      : [];
  const effort = efforts.find((e) => e.value === options?.effort);
  const canAddImages = Boolean(options?.images) && attachments.length < MAX_IMAGES_PER_MESSAGE;
  const commands = useMemo(() => options?.commands ?? [], [options?.commands]);

  // "/rev" at the start of the box: matching commands above it.
  const slash = /^\/([^\s]*)$/.exec(text)?.[1];
  const suggestions = useMemo(
    () => (slash === undefined ? [] : commands.filter((c) => c.name.toLowerCase().startsWith(slash.toLowerCase())).slice(0, 6)),
    [commands, slash],
  );

  const addImages = async (camera: boolean) => {
    try {
      if (camera) {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          toast(tr('composer.cameraDenied'), 'error');
          return;
        }
      }
      const room = MAX_IMAGES_PER_MESSAGE - attachments.length;
      const result = camera
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: room > 1, selectionLimit: room, quality: 1 });
      if (result.canceled) return;
      for (const asset of result.assets.slice(0, room)) {
        const key = newClientMsgId();
        setAttachments((list) => [...list, { key, uri: asset.uri }]);
        prepareImage(asset.uri, asset.width, asset.height).then(
          (prepared) => setAttachments((list) => list.map((a) => (a.key === key ? { ...a, prepared } : a))),
          () => setAttachments((list) => list.map((a) => (a.key === key ? { ...a, error: true } : a))),
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const stop = () => {
    const run = async () => {
      haptic.select();
      setStopping(true);
      const result = await act({ type: 'stop_session', sessionId: session.id });
      setStopping(false);
      if (result.ok) {
        // 'idle': the turn had ended already.
        const cut = result.detail === 'interrupted' || result.detail === 'idle' || session.source !== 'orca';
        // Cut off at once: show it stopped now rather than when the Mac's list next says so.
        if (cut) store.setLocal(session.id, { status: 'idle' }, 15_000);
        toast(cut ? tr('composer.stopped') : tr('composer.stopRequested'));
      } else {
        haptic.error();
        toast(result.error ?? tr('composer.stopFailed'), 'error');
      }
    };
    if (Platform.OS === 'web') return void run();
    Alert.alert(tr('composer.stopTitle'), hardStop ? tr('composer.stopHard') : tr('composer.stopSoft'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('composer.stop'), style: 'destructive', onPress: () => void run() },
    ]);
  };

  const preparing = attachments.some((a) => !a.prepared && !a.error);
  const send = (steer: boolean) => {
    const images = attachments.flatMap((a) => (a.prepared ? [a.prepared] : []));
    if ((!trimmed && !images.length) || preparing || !online) return;
    haptic.select();
    sendMessage({ sessionId: session.id, text: trimmed, images, placement: !busy ? 'turn' : canSteer && steer ? 'steer' : 'queued' });
    setText('');
    setAttachments([]);
    onSent?.();
  };

  const choose = async (key: 'model' | 'effort' | 'plan', value: string, done?: string) => {
    try {
      await setOption(key, value);
      if (done) toast(done);
    } catch (err) {
      haptic.error();
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const addActions: SheetAction[] = [
    ...(canAddImages
      ? [
          { icon: ImageIcon, title: tr('composer.photos'), onPress: () => setTimeout(() => void addImages(false), 350) },
          { icon: Camera, title: tr('composer.camera'), onPress: () => setTimeout(() => void addImages(true), 350) },
        ]
      : []),
    ...(commands.length ? [{ icon: Slash, title: tr('composer.commands'), onPress: () => setTimeout(() => setPanel('commands'), 300) }] : []),
  ];

  const showStop = canStop && !trimmed && !attachments.length;
  const disabled = showStop ? stopping : (!trimmed && !attachments.length) || preparing || !online;
  const filteredCommands = commands.filter((c) => !commandFilter.trim() || c.name.toLowerCase().includes(commandFilter.trim().toLowerCase()));

  return (
    <View style={[styles.wrap, { paddingBottom: space.sm + (keyboardVisible ? 0 : bottomInset), backgroundColor: t.bg }]}>
      {busy && (trimmed || attachments.length) ? (
        <Text style={[type.meta, styles.note, { color: t.muted }]}>{canSteer ? tr('composer.queueHint') : tr('composer.queueHintPlain')}</Text>
      ) : null}
      {suggestions.length ? (
        <View style={[styles.suggestions, { backgroundColor: t.card, borderColor: t.line }]}>
          {suggestions.map((c) => (
            <Pressable
              key={c.name}
              onPress={() => {
                haptic.select();
                setText(`/${c.name} `);
              }}
              style={({ pressed }) => [styles.suggestion, pressed && { backgroundColor: t.pressed }]}
            >
              <Text style={[type.small, { color: t.text, fontWeight: '600' }]}>/{c.name}</Text>
              {c.description ? (
                <Text style={[type.meta, { color: t.muted, flex: 1 }]} numberOfLines={1}>
                  {c.description}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={[styles.box, { backgroundColor: t.composer, borderColor: t.composerBorder }]}>
        {attachments.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.attachments}>
            {attachments.map((a) => (
              <View key={a.key} style={[styles.thumb, { borderColor: a.error ? t.bad : t.line }]}>
                <Image source={{ uri: a.uri }} style={StyleSheet.absoluteFill} />
                {!a.prepared && !a.error ? (
                  <View style={[StyleSheet.absoluteFill, styles.thumbOverlay]}>
                    <ActivityIndicator size="small" color="#fff" />
                  </View>
                ) : null}
                <Pressable
                  onPress={() => setAttachments((list) => list.filter((x) => x.key !== a.key))}
                  hitSlop={8}
                  style={styles.thumbRemove}
                  accessibilityRole="button"
                  accessibilityLabel={tr('composer.removeImage')}
                >
                  <X size={11} color="#fff" strokeWidth={3} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={online ? tr('composer.placeholder', { agent }) : tr('composer.offline')}
          placeholderTextColor={t.faint}
          multiline
          maxLength={MAX_MESSAGE_CHARS}
          style={[styles.input, { color: t.text }]}
          accessibilityLabel={tr('composer.input')}
        />
        <View style={styles.actions}>
          {canAddImages || commands.length ? (
            <Pressable onPress={() => setPanel('add')} hitSlop={6} style={[styles.round, { backgroundColor: t.raised }]} accessibilityRole="button" accessibilityLabel={tr('composer.add')}>
              <Plus size={18} color={t.text} strokeWidth={2.2} />
            </Pressable>
          ) : optionsPending ? (
            <View style={[styles.round, { backgroundColor: t.raised, opacity: 0.5 }]}>
              <Plus size={18} color={t.muted} strokeWidth={2.2} />
            </View>
          ) : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} style={{ flex: 1 }}>
            {optionsPending && !options ? (
              <>
                <View style={[styles.chip, styles.chipPlaceholder, { backgroundColor: t.raised, width: 84 }]} />
                <View style={[styles.chip, styles.chipPlaceholder, { backgroundColor: t.raised, width: 64 }]} />
              </>
            ) : null}
            {options?.models?.length ? (
              <Pressable onPress={() => setPanel('model')} style={[styles.chip, { backgroundColor: t.raised }]} accessibilityRole="button" accessibilityLabel={tr('composer.model')}>
                <Text style={[type.small, { color: t.text }]} numberOfLines={1}>
                  {model?.label ?? options.model ?? tr('composer.model')}
                </Text>
                <ChevronDown size={13} color={t.muted} />
              </Pressable>
            ) : null}
            {efforts.length ? (
              <Pressable onPress={() => setPanel('effort')} style={[styles.chip, { backgroundColor: t.raised }]} accessibilityRole="button" accessibilityLabel={tr('composer.effort')}>
                <Text style={[type.small, { color: t.text }]}>{effort?.label ?? tr('composer.effort')}</Text>
                <ChevronDown size={13} color={t.muted} />
              </Pressable>
            ) : null}
            {options?.plan !== undefined ? (
              <Pressable
                onPress={() => {
                  haptic.select();
                  void choose('plan', options.plan ? 'false' : 'true', options.plan ? tr('composer.planOff') : tr('composer.planOn'));
                }}
                style={[styles.chip, { backgroundColor: options.plan ? t.accentSoft : t.raised }]}
                accessibilityRole="switch"
                accessibilityState={{ checked: options.plan }}
              >
                <ClipboardList size={14} color={options.plan ? t.accent : t.muted} />
                <Text style={[type.small, { color: options.plan ? t.accent : t.text, fontWeight: options.plan ? '600' : '400' }]}>{tr('composer.plan')}</Text>
              </Pressable>
            ) : null}
          </ScrollView>
          <Pressable
            onPress={() => (showStop ? stop() : send(false))}
            onLongPress={() => {
              if (!canSteer || (!trimmed && !attachments.length)) return;
              haptic.press();
              setPanel('modes');
            }}
            disabled={disabled}
            hitSlop={4}
            style={[styles.round, { backgroundColor: showStop ? t.raised : t.primary, opacity: disabled ? 0.35 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel={showStop ? tr('composer.stop') : tr('composer.send')}
            accessibilityHint={canSteer && trimmed ? tr('composer.holdToSteer') : undefined}
          >
            {stopping ? (
              <ActivityIndicator size="small" color={showStop ? t.text : t.onPrimary} />
            ) : showStop ? (
              <Square size={13} color={t.text} fill={t.text} />
            ) : (
              <ArrowUp size={19} color={t.onPrimary} strokeWidth={2.4} />
            )}
          </Pressable>
        </View>
      </View>

      <ActionSheet visible={panel === 'add'} onClose={() => setPanel(null)} actions={addActions} />
      <ActionSheet
        visible={panel === 'modes'}
        onClose={() => setPanel(null)}
        actions={[
          { icon: ListEnd, title: tr('composer.queue'), description: tr('composer.queueDescription'), onPress: () => send(false) },
          { icon: CornerDownRight, title: tr('composer.steer'), description: tr('composer.steerDescription'), onPress: () => send(true) },
        ]}
      />
      <ActionSheet
        visible={panel === 'model'}
        onClose={() => setPanel(null)}
        title={tr('composer.model')}
        actions={(options?.models ?? []).map((m) => ({
          title: m.label,
          ...(m.description ? { description: m.description } : {}),
          selected: m.id === options?.model,
          onPress: () => void choose('model', m.id, tr('composer.modelSet', { model: m.label })),
        }))}
      />
      <ActionSheet
        visible={panel === 'effort'}
        onClose={() => setPanel(null)}
        title={tr('composer.effort')}
        actions={efforts.map((e) => ({ title: e.label, selected: e.value === options?.effort, onPress: () => void choose('effort', e.value) }))}
      />
      <Sheet visible={panel === 'commands'} onClose={() => setPanel(null)} title={tr('composer.commands')}>
        <View style={[styles.search, { backgroundColor: t.card }]}>
          <Search size={16} color={t.muted} />
          <TextInput
            value={commandFilter}
            onChangeText={setCommandFilter}
            placeholder={tr('composer.searchCommands')}
            placeholderTextColor={t.faint}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.searchInput, { color: t.text }]}
          />
        </View>
        <ScrollView style={{ maxHeight: height * 0.5 }} keyboardShouldPersistTaps="handled">
          <View style={[styles.commandGroup, { backgroundColor: t.card }]}>
            {options?.compact ? (
              <Pressable
                onPress={() => {
                  setPanel(null);
                  void act({ type: 'compact_session', sessionId: session.id }, 200_000).then((r) =>
                    r.ok ? toast(tr('composer.compacted')) : toast(r.error ?? tr('composer.sendFailed'), 'error'),
                  );
                  toast(tr('composer.compacting'));
                }}
                style={({ pressed }) => [styles.command, pressed && { backgroundColor: t.pressed }]}
              >
                <Minimize2 size={16} color={t.secondary} />
                <View style={{ flex: 1 }}>
                  <Text style={[type.body, { color: t.text }]}>/compact</Text>
                  <Text style={[type.meta, { color: t.muted }]}>{tr('composer.compactDescription')}</Text>
                </View>
              </Pressable>
            ) : null}
            {filteredCommands.map((c) => (
              <Pressable
                key={c.name}
                onPress={() => {
                  haptic.select();
                  setText(`/${c.name} `);
                  setPanel(null);
                }}
                style={({ pressed }) => [styles.command, { borderTopColor: t.line }, pressed && { backgroundColor: t.pressed }]}
              >
                {c.skill ? <Check size={16} color={t.faint} /> : <Slash size={16} color={t.secondary} />}
                <View style={{ flex: 1 }}>
                  <Text style={[type.body, { color: t.text }]}>/{c.name}</Text>
                  {c.description ? (
                    <Text style={[type.meta, { color: t.muted }]} numberOfLines={2}>
                      {c.description}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      </Sheet>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: space.md, paddingTop: space.xs },
  note: { paddingHorizontal: space.sm, paddingBottom: space.xs },
  suggestions: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.control, marginBottom: space.xs, overflow: 'hidden' },
  suggestion: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingVertical: 9 },
  box: { borderWidth: 1, borderRadius: radius.floating - 2, paddingHorizontal: 6, paddingTop: 6, paddingBottom: 6, borderCurve: 'continuous' },
  attachments: { gap: space.sm, paddingHorizontal: 6, paddingTop: 4, paddingBottom: 2 },
  thumb: { width: 56, height: 56, borderRadius: 10, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  thumbOverlay: { backgroundColor: 'rgba(0,0,0,0.4)', alignItems: 'center', justifyContent: 'center' },
  thumbRemove: { position: 'absolute', top: 3, right: 3, width: 18, height: 18, borderRadius: 9, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  input: { fontSize: 16, lineHeight: 22, minHeight: 36, maxHeight: 150, paddingHorizontal: 10, paddingTop: Platform.OS === 'ios' ? 8 : 6, paddingBottom: Platform.OS === 'ios' ? 8 : 6 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  chips: { gap: 6, alignItems: 'center', paddingHorizontal: 2 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 32, paddingHorizontal: 11, borderRadius: radius.pill, maxWidth: 190 },
  chipPlaceholder: { opacity: 0.6 },
  round: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.control, paddingHorizontal: space.md, height: 40, marginHorizontal: space.lg, marginBottom: space.md },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 0 },
  commandGroup: { marginHorizontal: space.lg, borderRadius: radius.card, overflow: 'hidden' },
  command: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: space.lg, paddingVertical: 11, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'transparent' },
});
