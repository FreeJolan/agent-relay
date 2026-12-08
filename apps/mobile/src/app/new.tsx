import type { LaunchTargets, MacMessage } from '@agent-relay/protocol';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { relativeTime } from '../format';
import { useT } from '../i18n';
import { newClientMsgId, useRelay } from '../relay/RelayProvider';
import { useTheme, type Theme } from '../theme';

type Source = 'orca' | 'antigravity';

function Segment({ label, selected, disabled, onPress, t }: { label: string; selected: boolean; disabled: boolean; onPress: () => void; t: Theme }) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      style={[styles.segment, { backgroundColor: selected ? t.card : 'transparent', opacity: disabled ? 0.4 : 1 }]}
    >
      <Text style={{ color: selected ? t.text : t.muted, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

export default function NewTaskScreen() {
  const t = useTheme();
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

  const create = async () => {
    setBusy(true);
    setError(null);
    const result = await act({
      type: 'create_session',
      clientMsgId: clientMsgId.current,
      target: source === 'orca' ? { source: 'orca', workspaceId, agent } : { source: 'antigravity' },
      prompt: prompt.trim(),
    });
    setBusy(false);
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(result.ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error);
    }
    if (!result.ok) {
      setError(result.error ?? tr('new.failed'));
      return;
    }
    if (result.detail) router.replace({ pathname: '/session/[id]', params: { id: result.detail } });
    else router.back();
  };

  if (!targets) {
    return (
      <View style={styles.center}>
        {loadError ? (
          <>
            <Text style={{ color: t.bad, textAlign: 'center' }}>{loadError}</Text>
            <Pressable onPress={retry} style={{ marginTop: 12 }}>
              <Text style={{ color: t.accent }}>{tr('common.retry')}</Text>
            </Pressable>
          </>
        ) : connection.status === 'online' ? (
          <ActivityIndicator />
        ) : (
          <Text style={{ color: t.muted }}>{tr('new.offline')}</Text>
        )}
      </View>
    );
  }

  return (
    <KeyboardAwareScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" bottomOffset={24}>
      <View style={[styles.segments, { backgroundColor: t.code }]}>
        <Segment label="Orca" selected={source === 'orca'} disabled={!targets.orca} onPress={() => setSource('orca')} t={t} />
        <Segment label="Antigravity" selected={source === 'antigravity'} disabled={!agAvailable} onPress={() => setSource('antigravity')} t={t} />
      </View>

      {source === 'orca' && targets.orca ? (
        <>
          <Text style={[styles.label, { color: t.muted }]}>Agent</Text>
          <View style={styles.chips}>
            {targets.orca.agents.map((a) => (
              <Pressable
                key={a.id}
                onPress={() => setAgent(a.id)}
                style={[styles.chip, { borderColor: agent === a.id ? t.accent : t.line, backgroundColor: agent === a.id ? t.accentSoft : t.card }]}
              >
                <Text style={{ color: agent === a.id ? t.accent : t.text }}>{a.name}</Text>
              </Pressable>
            ))}
          </View>
          {agent && agent !== 'claude' ? (
            <Text style={[styles.note, { color: t.muted }]}>{tr('new.terminalNote')}</Text>
          ) : null}

          <Text style={[styles.label, { color: t.muted }]}>
            {selected ? tr('new.workspaceSelected', { name: selected.name }) : tr('new.workspace')}
          </Text>
          <TextInput
            value={filter}
            onChangeText={setFilter}
            placeholder={tr('new.searchWorkspaces')}
            placeholderTextColor={t.faint}
            autoCapitalize="none"
            style={[styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }]}
          />
          <ScrollView style={[styles.list, { borderColor: t.line, backgroundColor: t.card }]} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {workspaces.map((w) => {
              const active = w.id === workspaceId;
              return (
                <Pressable
                  key={w.id}
                  onPress={() => setWorkspaceId(w.id)}
                  style={[styles.row, { borderColor: t.line, backgroundColor: active ? t.accentSoft : 'transparent' }]}
                >
                  <Text style={{ color: active ? t.accent : t.text, fontWeight: '600' }} numberOfLines={1}>
                    {w.name}
                  </Text>
                  <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>
                    {[w.repo, w.branch].filter(Boolean).join(' · ') || w.path} · {relativeTime(w.lastActivityAt, tr)}
                  </Text>
                </Pressable>
              );
            })}
            {workspaces.length === 0 ? <Text style={{ color: t.muted, padding: 12 }}>{tr('new.noWorkspaces')}</Text> : null}
          </ScrollView>
        </>
      ) : (
        <Text style={[styles.note, { color: t.muted }]}>{tr('new.antigravityNote')}</Text>
      )}

      <Text style={[styles.label, { color: t.muted }]}>{tr('new.prompt')}</Text>
      <TextInput
        value={prompt}
        onChangeText={setPrompt}
        placeholder={tr('new.promptPlaceholder')}
        placeholderTextColor={t.faint}
        multiline
        style={[styles.input, styles.prompt, { color: t.text, borderColor: t.line, backgroundColor: t.card }]}
      />
      {error ? <Text style={{ color: t.bad }}>{error}</Text> : null}
      <Pressable
        disabled={!canCreate}
        onPress={() => void create()}
        style={[styles.primary, { backgroundColor: t.accent, opacity: canCreate ? 1 : 0.4 }]}
        accessibilityRole="button"
      >
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{tr('new.create')}</Text>}
      </Pressable>
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 10, paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  segments: { flexDirection: 'row', borderRadius: 10, padding: 3 },
  segment: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 8 },
  label: { fontSize: 13, fontWeight: '600', marginTop: 6 },
  note: { fontSize: 12, lineHeight: 18 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  prompt: { minHeight: 110, textAlignVertical: 'top' },
  list: { maxHeight: 260, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10 },
  row: { paddingHorizontal: 12, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, gap: 2 },
  primary: { height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
