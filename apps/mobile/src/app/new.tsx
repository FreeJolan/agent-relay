import type { LaunchTargets, MacMessage } from '@agent-relay/protocol';
import { router } from 'expo-router';
import { Check, Cpu, FolderGit2, Gauge, Search } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { relativeTime } from '../format';
import { useT } from '../i18n';
import { newClientMsgId, useRelay } from '../relay/RelayProvider';
import { ActionSheet, Sheet } from '../components/Sheet';
import { Button, Group, GroupRow, NavBar, SectionHeader, StateView } from '../components/ui';
import { haptic } from '../haptics';
import { radius, space, type, useTheme, type Theme } from '../theme';

type Source = 'orca' | 'antigravity';

function Segment({ label, selected, disabled, onPress, t }: { label: string; selected: boolean; disabled: boolean; onPress: () => void; t: Theme }) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      style={[styles.segment, { backgroundColor: selected ? t.card : 'transparent', opacity: disabled ? 0.4 : 1, shadowOpacity: selected ? 0.06 : 0 }]}
    >
      <Text style={{ color: selected ? t.text : t.muted, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

export default function NewTaskScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const tr = useT();
  const { query, act, connection } = useRelay();
  const [targets, setTargets] = useState<LaunchTargets | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [source, setSource] = useState<Source>('orca');
  const [agent, setAgent] = useState<string>('');
  const [workspaceId, setWorkspaceId] = useState<string>('');
  const [filter, setFilter] = useState('');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [model, setModel] = useState<string | undefined>(undefined);
  const [effort, setEffort] = useState<string | undefined>(undefined);
  const [choosing, setChoosing] = useState<'model' | 'effort' | null>(null);
  const { height } = useWindowDimensions();
  const clientMsgId = useRef(newClientMsgId());

  // Only state setters inside: stable, so the effect below does not re-run because of it.
  const applyTargets = useCallback((m: MacMessage) => {
    if (m.type !== 'targets') return;
    setTargets(m.targets);
    const agents = m.targets.orca?.agents ?? [];
    setAgent((cur) => cur || agents.find((a) => a.default)?.id || agents[0]?.id || '');
    setWorkspaceId((cur) => cur || m.targets.orca?.workspaces[0]?.id || '');
    if (!m.targets.orca && m.targets.antigravity?.available) setSource('antigravity');
  }, []);

  // Load the targets once the Mac is reachable.
  const online = connection.status === 'online';
  const loaded = targets !== null;
  useEffect(() => {
    if (!online || loaded) return;
    let alive = true;
    query({ type: 'list_targets' })
      .then((m) => alive && applyTargets(m))
      .catch((err: Error) => alive && setLoadError(err.message));
    return () => {
      alive = false;
    };
  }, [online, loaded, query, applyTargets]);

  const retry = () => {
    setLoadError(null);
    query({ type: 'list_targets' })
      .then(applyTargets)
      .catch((err: Error) => setLoadError(err.message));
  };

  const workspaces = useMemo(() => {
    const all = targets?.orca?.workspaces ?? [];
    const q = filter.trim().toLowerCase();
    return q ? all.filter((w) => `${w.name} ${w.repo ?? ''} ${w.branch ?? ''} ${w.path}`.toLowerCase().includes(q)) : all;
  }, [targets, filter]);
  const selected = targets?.orca?.workspaces.find((w) => w.id === workspaceId);
  const agAvailable = targets?.antigravity?.available ?? false;
  const canCreate = prompt.trim().length > 0 && !busy && (source === 'antigravity' ? agAvailable : Boolean(agent && workspaceId));
  // Models for the chosen target; nothing chosen = the agent's own default.
  const models = (source === 'antigravity' ? targets?.antigravity?.models : targets?.orca?.models?.[agent]) ?? [];
  const chosen = models.find((m) => m.id === model);
  const efforts = chosen?.efforts ?? [];

  const create = async () => {
    setBusy(true);
    setError(null);
    const result = await act({
      type: 'create_session',
      clientMsgId: clientMsgId.current,
      target: source === 'orca' ? { source: 'orca', workspaceId, agent } : { source: 'antigravity' },
      prompt: prompt.trim(),
      ...(chosen ? { model: chosen.id, ...(effort && efforts.some((e) => e.value === effort) ? { effort } : {}) } : {}),
    });
    setBusy(false);
    if (result.ok) haptic.success();
    else haptic.error();
    if (!result.ok) {
      setError(result.error ?? tr('new.failed'));
      return;
    }
    if (result.detail) router.replace({ pathname: '/session/[id]', params: { id: result.detail } });
    else router.back();
  };

  const nav = <NavBar title={tr('nav.newTask')} modal={Platform.OS === 'ios'} background={t.grouped} />;

  if (!targets) {
    return (
      <View style={{ flex: 1, backgroundColor: t.grouped }}>
        {nav}
        {loadError ? (
          <StateView title={tr('new.loadFailed')} body={loadError} action={<Button title={tr('common.retry')} kind="secondary" onPress={retry} />} />
        ) : connection.status === 'online' ? (
          <StateView loading />
        ) : (
          <StateView body={tr('new.offline')} />
        )}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      {nav}
      <KeyboardAwareScrollView contentContainerStyle={[styles.page, { paddingBottom: 48 + insets.bottom }]} keyboardShouldPersistTaps="handled" bottomOffset={24}>
        <View style={[styles.segments, { backgroundColor: t.raised }]}>
          <Segment label="Orca" selected={source === 'orca'} disabled={!targets.orca} onPress={() => (setSource('orca'), setModel(undefined), setEffort(undefined))} t={t} />
          <Segment
            label="Antigravity"
            selected={source === 'antigravity'}
            disabled={!agAvailable}
            onPress={() => (setSource('antigravity'), setModel(undefined), setEffort(undefined))}
            t={t}
          />
        </View>

        {source === 'orca' && targets.orca ? (
          <>
            <SectionHeader title={tr('new.agent')} flush />
            <View style={styles.chips}>
              {targets.orca.agents.map((a) => {
                const active = agent === a.id;
                return (
                  <Pressable
                    key={a.id}
                    onPress={() => {
                      haptic.select();
                      setAgent(a.id);
                      setModel(undefined);
                      setEffort(undefined);
                    }}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: active }}
                    style={[styles.chip, { backgroundColor: active ? t.primary : t.card }]}
                  >
                    <Text style={[type.small, { color: active ? t.onPrimary : t.text, fontWeight: active ? '600' : '400' }]}>{a.name}</Text>
                  </Pressable>
                );
              })}
            </View>
            {agent && agent !== 'claude' ? <Text style={[type.meta, styles.note, { color: t.muted }]}>{tr('new.terminalNote')}</Text> : null}

            <SectionHeader title={tr('new.workspace')} flush />
            <Group style={{ marginHorizontal: 0 }}>
              <GroupRow
                icon={FolderGit2}
                title={selected?.name ?? tr('new.pickWorkspace')}
                subtitle={selected ? [selected.repo, selected.branch].filter(Boolean).join(' · ') || selected.path : undefined}
                onPress={() => setPicking(true)}
              />
            </Group>
          </>
        ) : (
          <Text style={[type.small, styles.note, { color: t.muted }]}>{tr('new.antigravityNote')}</Text>
        )}

        {models.length ? (
          <>
            <SectionHeader title={tr('new.model')} flush />
            <Group style={{ marginHorizontal: 0 }}>
              <GroupRow icon={Cpu} title={chosen?.label ?? tr('new.defaultModel')} {...(chosen?.description ? { subtitle: chosen.description } : {})} onPress={() => setChoosing('model')} />
              {efforts.length ? (
                <GroupRow icon={Gauge} title={tr('new.effort')} value={efforts.find((e) => e.value === effort)?.label ?? tr('new.defaultEffort')} onPress={() => setChoosing('effort')} />
              ) : null}
            </Group>
          </>
        ) : null}

        <SectionHeader title={tr('new.prompt')} flush />
        <TextInput
          value={prompt}
          onChangeText={setPrompt}
          placeholder={tr('new.promptPlaceholder')}
          placeholderTextColor={t.faint}
          multiline
          style={[styles.prompt, { color: t.text, backgroundColor: t.card }]}
        />
        {error ? <Text style={[type.small, { color: t.bad, marginTop: space.sm }]}>{error}</Text> : null}
        <Button title={tr('new.create')} onPress={() => void create()} disabled={!canCreate} busy={busy} style={{ marginTop: space.lg }} />
      </KeyboardAwareScrollView>

      <ActionSheet
        visible={choosing === 'model'}
        onClose={() => setChoosing(null)}
        title={tr('new.model')}
        actions={[
          { title: tr('new.defaultModel'), selected: !chosen, onPress: () => (setModel(undefined), setEffort(undefined)) },
          ...models.map((m) => ({
            title: m.label,
            ...(m.description ? { description: m.description } : {}),
            selected: m.id === model,
            onPress: () => (setModel(m.id), setEffort(undefined)),
          })),
        ]}
      />
      <ActionSheet
        visible={choosing === 'effort'}
        onClose={() => setChoosing(null)}
        title={tr('new.effort')}
        actions={[
          { title: tr('new.defaultEffort'), selected: !effort, onPress: () => setEffort(undefined) },
          ...efforts.map((e) => ({ title: e.label, selected: e.value === effort, onPress: () => setEffort(e.value) })),
        ]}
      />
      <Sheet visible={picking} onClose={() => setPicking(false)} title={tr('new.workspace')}>
        <View style={[styles.search, { backgroundColor: t.card, marginHorizontal: space.lg }]}>
          <Search size={16} color={t.muted} />
          <TextInput
            value={filter}
            onChangeText={setFilter}
            placeholder={tr('new.searchWorkspaces')}
            placeholderTextColor={t.faint}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.searchInput, { color: t.text }]}
          />
        </View>
        <ScrollView style={{ maxHeight: height * 0.55, marginTop: space.md }} keyboardShouldPersistTaps="handled">
          <Group>
            {workspaces.map((w) => (
              <GroupRow
                key={w.id}
                icon={FolderGit2}
                title={w.name}
                subtitle={`${[w.repo, w.branch].filter(Boolean).join(' · ') || w.path} · ${relativeTime(w.lastActivityAt, tr)}`}
                chevron={false}
                trailing={w.id === workspaceId ? <Check size={18} color={t.accent} /> : undefined}
                onPress={() => {
                  haptic.select();
                  setWorkspaceId(w.id);
                  setPicking(false);
                }}
              />
            ))}
          </Group>
          {workspaces.length === 0 ? <StateView body={tr('new.noWorkspaces')} /> : null}
        </ScrollView>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { padding: space.lg, paddingBottom: 48 },
  segments: { flexDirection: 'row', borderRadius: radius.control, padding: 3 },
  segment: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: radius.control - 3, shadowColor: '#000', shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  note: { marginTop: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 8 },
  prompt: { minHeight: 140, borderRadius: radius.card, paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.md, fontSize: 16, lineHeight: 22, textAlignVertical: 'top' },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.control, paddingHorizontal: space.md, height: 40 },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 0 },
});
