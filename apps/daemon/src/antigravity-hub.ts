/**
 * The running Antigravity app's "hub" language server: its port and CSRF token are in
 * ~/.gemini/antigravity/daemon/hub_*.json while the app is open. It serves the same
 * Connect-JSON RPCs the desktop UI uses (localhost only).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ModelOption } from '@agent-relay/protocol';
import { m, type Text } from './i18n';

export interface AntigravityHub {
  httpPort: number;
  csrfToken: string;
}

const SERVICE = 'exa.language_server_pb.LanguageServerService';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function antigravityHub(dir = join(homedir(), '.gemini', 'antigravity', 'daemon')): AntigravityHub | undefined {
  if (!existsSync(dir)) return undefined;
  const newest = readdirSync(dir)
    .filter((f) => /^hub_.*\.json$/.test(f))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!newest) return undefined;
  try {
    const hub = JSON.parse(readFileSync(newest, 'utf8')) as { httpPort?: number; csrfToken?: string };
    return hub.httpPort ? { httpPort: hub.httpPort, csrfToken: hub.csrfToken ?? '' } : undefined;
  } catch {
    return undefined;
  }
}

/** Environment for `language_server agentapi …` so it talks to the running app. */
export function agentapiEnv(hub: AntigravityHub): NodeJS.ProcessEnv {
  return { ...process.env, ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${hub.httpPort}`, ANTIGRAVITY_CSRF_TOKEN: hub.csrfToken };
}

export async function hubRpc<T = unknown>(hub: AntigravityHub, method: string, body: unknown, timeoutMs = 15_000): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${hub.httpPort}/${SERVICE}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': hub.csrfToken },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * Stop the conversation's current run, like the stop button in the app. The step that is
 * executing is cut off; background commands it started keep running.
 */
export async function stopAntigravity(conversationId: string): Promise<{ ok: boolean; error?: Text }> {
  if (!UUID.test(conversationId)) return { ok: false, error: m('error.invalidSessionId') };
  const hub = antigravityHub();
  if (!hub) return { ok: false, error: m('error.agNotRunning') };
  try {
    await hubRpc(hub, 'CancelCascadeInvocation', { cascadeId: conversationId });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : String(err) };
  }
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

interface GroupedModel {
  displayName?: string;
  supportedThinkingLevels?: { thinkingSuffix?: string; thinkingDisplayName?: string }[];
}

let modelCache: { at: number; models: ModelOption[] } | undefined;

/**
 * The models the app offers (its model picker: a model plus a thinking level). The id a message
 * names is `<model>-<level>` (e.g. gemini-4-neon-low), see antigravityModelId.
 */
export async function antigravityModels(hub: AntigravityHub, maxAgeMs = 10 * 60_000, timeoutMs = 15_000): Promise<ModelOption[]> {
  if (modelCache && Date.now() - modelCache.at < maxAgeMs) return modelCache.models;
  const status = await hubRpc<{ userStatus?: { cascadeModelConfigData?: { groupedModels?: Record<string, GroupedModel> } } }>(hub, 'GetUserStatus', {}, timeoutMs);
  const grouped = status.userStatus?.cascadeModelConfigData?.groupedModels ?? {};
  const models: ModelOption[] = Object.entries(grouped).map(([id, g]) => {
    const efforts = (g.supportedThinkingLevels ?? []).flatMap((l) =>
      l.thinkingSuffix ? [{ value: l.thinkingSuffix, label: l.thinkingDisplayName ?? l.thinkingSuffix }] : [],
    );
    return { id, label: g.displayName ?? id, ...(efforts.length ? { efforts } : {}) };
  });
  modelCache = { at: Date.now(), models };
  return models;
}

/** The id `agentapi --model` takes for a model and thinking level. */
export function antigravityModelId(model: string, effort?: string): string {
  return effort ? `${model}-${effort}` : model;
}

/** Splits a used model name ("gemini-4-neon-medium") into a listed model and its level. */
export function splitAntigravityModel(used: string, models: ModelOption[]): { model: string; effort?: string } {
  const match = models
    .filter((m) => used === m.id || used.startsWith(`${m.id}-`))
    .sort((a, b) => b.id.length - a.id.length)[0];
  if (!match) return { model: used };
  const rest = used.slice(match.id.length + 1);
  const effort = match.efforts?.find((e) => e.value === rest)?.value;
  return { model: match.id, ...(effort ? { effort } : {}) };
}

/**
 * Posts a message with images as the user, the way the app's own composer does (the images are
 * saved in the conversation's .user_uploaded folder and recorded on the message).
 */
export async function sendWithImages(hub: AntigravityHub, conversationId: string, text: string, images: { mimeType: string; data: Buffer }[]): Promise<void> {
  await hubRpc(
    hub,
    'SendUserCascadeMessage',
    {
      cascadeId: conversationId,
      items: text ? [{ text }] : [],
      media: images.map((image) => ({ mimeType: image.mimeType, inlineData: image.data.toString('base64') })),
    },
    60_000,
  );
}
