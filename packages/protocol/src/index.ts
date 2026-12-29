/**
 * Wire protocol between the phone, the Vercel relay and the Mac daemon.
 *
 * The relay only sees the envelope layer defined here. Everything inside
 * `d` is end-to-end encrypted between the phone and the Mac (added in M1
 * pairing work) and is opaque to the relay and to Upstash.
 */

// ---------------------------------------------------------------------------
// Unified session model (Mac daemon -> phone, inside the encrypted payload)
// ---------------------------------------------------------------------------

/** Where a session lives on the Mac. */
export type SessionSource = 'orca' | 'antigravity' | 'codex';

export type SessionStatus =
  /** A turn is in progress. */
  | 'running'
  /** The agent asked a question and is waiting for an answer. */
  | 'waiting_answer'
  /** A tool call is waiting for permission. */
  | 'needs_approval'
  /** Waiting on something only the desktop can do. */
  | 'waiting_desktop'
  /** The last turn finished; the agent waits for the next message. */
  | 'idle'
  | 'error';

export interface Session {
  /** `<source>:<native id>`, stable across daemon restarts. */
  id: string;
  source: SessionSource;
  /** Underlying agent, e.g. `claude`, `codex`, `antigravity`. */
  agent: string;
  /** Orca: `chat` or `terminal`. Antigravity: always `chat`. */
  surface: 'chat' | 'terminal';
  title: string;
  /** Orca workspace / repo, or the Antigravity workspace when there is one. */
  project?: string;
  status: SessionStatus;
  /** Epoch ms of the last change the source reports. */
  lastActivityAt: number;
  /** Short preview of the latest assistant output. */
  summary?: string;
  /** Set when the source cannot return history for this session (no detail view). */
  noHistory?: true;
  /** The phone can send messages to this session. */
  canSend?: true;
  /** Something the agent is waiting on that the phone can answer. Overrides `status`. */
  pending?: PendingInteraction;
  /**
   * The agent did something nobody has looked at yet. Use the desktop's own read state
   * where available, otherwise the phone's last read mark.
   */
  unread?: true;
}

// ---------------------------------------------------------------------------
// Interactions the phone can answer (M2)
// ---------------------------------------------------------------------------

export interface PendingQuestionItem {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
}

export type PendingInteraction =
  /** Claude AskUserQuestion / Antigravity ask_question. */
  | {
      id: string;
      kind: 'question';
      createdAt: number;
      questions: PendingQuestionItem[];
      /**
       * Antigravity only: the question is held for the phone, so the desktop does
       * not show it until it is answered or released (the Mac user comes back).
       */
      heldForPhone?: true;
    }
  /** Claude ExitPlanMode: approve or reject a plan. */
  | { id: string; kind: 'plan'; createdAt: number; plan: string }
  /** A tool permission request. Some Codex commands can only be refused by cancelling the turn. */
  | { id: string; kind: 'permission'; createdAt: number; toolName: string; summary: string; endsTurnOnDeny?: true };

export type SessionEventKind =
  | 'user_msg'
  | 'assistant_msg'
  | 'system_msg'
  | 'tool_call'
  | 'tool_result'
  | 'question'
  | 'question_answered'
  | 'error'
  /** The agent's reasoning (rich-history phones only). */
  | 'thinking'
  /** Something that happened to the conversation itself, see `notice` (rich-history phones only). */
  | 'notice';

export interface SessionEvent {
  sessionId: string;
  /**
   * Antigravity: the transcript step index (stable). Orca: the position inside
   * the returned window of newest entries (not stable across reads).
   */
  seq: number;
  /** Epoch ms when the source records it (Orca chat history has no timestamps). */
  ts?: number;
  kind: SessionEventKind;
  text?: string;
  tool?: ToolInfo;
  /** Images that belong to this event (pasted by the user, returned by a tool). Fetch them with `read_image`. */
  images?: EventImage[];
  /** `notice` events: what happened. */
  notice?: 'compacted' | 'interrupted';
}

export interface ToolInfo {
  name: string;
  /** 'done' | 'error' | the host's own state. */
  state?: string;
  /** One line saying what the call does (command, file, query). */
  summary?: string;
  /** Pairs a tool_result with its tool_call. */
  callId?: string;
  /** tool_call: what the call does, in a shape the phone shows the way the desktop does. */
  detail?: ToolDetail;
  /** tool_result: `text` is only the start of the output. */
  truncated?: true;
}

/** Structured input of the tool calls the phone shows specially. Text fields are capped by the Mac. */
export type ToolDetail =
  | { kind: 'shell'; command: string; description?: string }
  | { kind: 'read'; path: string }
  /** Grep / Glob / file search. */
  | { kind: 'search'; pattern: string; path?: string }
  | { kind: 'web'; url?: string; query?: string }
  /**
   * A file edit. `diff`: lines starting with ' ', '-' or '+', and '@@' between separate changes.
   * `write`: the whole file was written (every line is '+').
   */
  | { kind: 'edit'; path: string; diff: string; added: number; removed: number; write?: true; truncated?: true }
  /** `active`: what an in-progress task is doing right now (Claude's activeForm). */
  | { kind: 'todos'; items: { text: string; status: 'pending' | 'in_progress' | 'completed'; active?: string }[] }
  | { kind: 'question'; questions: { question: string; options: string[] }[] }
  | { kind: 'plan'; plan: string }
  | { kind: 'agent'; description: string; agentType?: string }
  | { kind: 'mcp'; server: string; tool: string; arg?: string }
  /** Claude's task tools (TaskCreate / TaskUpdate / TaskList / TaskGet). */
  | { kind: 'task'; op: 'create' | 'update' | 'list' | 'get'; subject?: string; taskId?: string; status?: string };

/**
 * Optional parts of the protocol a phone understands, sent in `hello`. The Mac leaves out what a phone
 * does not list, so older apps keep working unchanged.
 * - `rich-history`: `thinking` / `notice` events, `ToolInfo.callId/detail/truncated`, event `images`.
 * - `visuals`: Orca chat visuals end with a link that opens the page (`agent-relay-visual:<file>`,
 *   read with `read_visual`); without it they show only as Markdown.
 */
export type PhoneFeature = 'rich-history' | 'visuals';

/** An image the Mac can send on request. `id` is opaque to the phone and only valid within its session. */
export interface EventImage {
  id: string;
  /** Pixel size of the original, when known: the phone sizes the placeholder before it loads. */
  width?: number;
  height?: number;
}

/** What `read_image` asks for: an image of an event, or an image file a reply links to (Markdown `![](path)`). */
export type ImageRef = { id: string } | { path: string };

export interface Workspace {
  id: string;
  name: string;
  repo?: string;
  branch?: string;
  path: string;
  lastActivityAt: number;
}

/** Where the phone can start a new task. */
export interface LaunchTargets {
  orca?: {
    agents: { id: string; name: string; default?: true }[];
    /** Recent, non-archived Orca workspaces (git worktrees and folders). */
    workspaces: Workspace[];
    /** Models a new task can use, by agent id (only agents whose models Orca can list). */
    models?: Record<string, ModelOption[]>;
  };
  antigravity?: { available: boolean; models?: ModelOption[] };
  codex?: { workspaces: Workspace[]; models?: ModelOption[] };
}

/** A model an agent can use, with the reasoning levels it offers. */
export interface ModelOption {
  id: string;
  label: string;
  /** One line about the model ("Best for everyday, complex tasks"). */
  description?: string;
  efforts?: { value: string; label: string }[];
  default?: true;
}

/** What the phone can change about a session; only what the agent supports is present. */
export interface SessionOptions {
  models?: ModelOption[];
  /** The model in use (may be missing from `models` when the agent picked one itself). */
  model?: string;
  /** The reasoning level in use (a `value` of the model's `efforts`). */
  effort?: string;
  /** Plan mode on or off; absent when the agent has none. */
  plan?: boolean;
  /** Messages from the phone may carry images. */
  images?: true;
  /** Slash commands and skills the agent offers. */
  commands?: { name: string; description?: string; skill?: true }[];
  /** The conversation can be compacted from the phone. */
  compact?: true;
  /** The session can be renamed from the phone. */
  rename?: true;
}

/** Largest image the phone may upload, and how many go with one message. */
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 6;
/** Bytes of image data in one `upload_image` request (base64 in the request is 4/3 of this). */
export const UPLOAD_CHUNK_BYTES = 192 * 1024;

/** What a session's work changed, for review on the phone. */
export type SessionChanges =
  | {
      kind: 'git';
      root: string;
      branch?: string;
      /** Uncommitted changes against HEAD, plus untracked files. */
      files: { path: string; status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'other'; added?: number; removed?: number }[];
      /** Most recent commits on the current branch. */
      commits: { hash: string; subject: string; ts: number }[];
      truncated?: true;
    }
  /** Antigravity's documents for the conversation (task list, plan, walkthrough…). */
  | { kind: 'artifacts'; files: { path: string; size: number; mtime: number }[] }
  | { kind: 'none'; reason: string };

export interface SourceError {
  source: SessionSource;
  message: string;
}

/** Sections of the Mac's self-check (`agent-relay doctor`). */
export type HealthGroup = 'mac' | 'network' | 'orca' | 'antigravity' | 'codex';

/** One item of the Mac's self-check. */
export interface HealthCheck {
  /** Stable id, e.g. `orca.app`. */
  id: string;
  group: HealthGroup;
  label: string;
  /** `skip`: not applicable on this Mac (e.g. Codex not installed). */
  level: 'ok' | 'warn' | 'fail' | 'skip';
  detail?: string;
  /** What to do on the Mac to fix it. */
  fix?: string;
}

export interface HealthReport {
  checkedAt: number;
  checks: HealthCheck[];
}

// ---------------------------------------------------------------------------
// App layer: phone <-> Mac daemon, carried in the opaque `d` of relay frames.
//
// `d` is a sealed JSON envelope from @agent-relay/crypto ({v, n, c}) whose
// plaintext is a PhoneRequest / MacMessage. The only plaintext messages are the
// pairing handshake (PairRequest / PlainMacMessage), which carries no secrets.
// ---------------------------------------------------------------------------

/** First message from a freshly paired phone, sent in the clear. */
export interface PairRequest {
  type: 'pair';
  deviceId: string;
  /** Phone static X25519 public key (base64url). */
  devicePub: string;
  /** Human-readable device name shown on the Mac. */
  name: string;
  /** HMAC proof that the phone saw the QR secret (see @agent-relay/crypto). */
  proof: string;
  /** Language for the Mac's answer (default English). */
  locale?: UiLocale;
}

/** Languages the app and the daemon can show (English is the default). */
export type UiLocale = 'en' | 'zh';

/** Mac messages that are sent in the clear. */
export type PlainMacMessage =
  | { type: 'pair_result'; ok: true; machineName: string }
  /** `code`: machine-readable reason (`already_used`, `expired`, `bad_proof`, …); `error` is in the requested locale. */
  | { type: 'pair_result'; ok: false; error: string; code?: string }
  /** The Mac does not know this device (never paired, or revoked): pair again. */
  | { type: 'not_paired'; message: string };

/** Long edge of images the Mac sends to the phone. */
export const MAX_IMAGE_EDGE = 1280;

/** Longest message the phone may send. */
export const MAX_MESSAGE_CHARS = 20_000;

/** The phone must send a heartbeat at least this often while it wants updates. */
export const PHONE_HEARTBEAT_MS = 30_000;
/** The Mac stops sending to a phone it has not heard from for this long. */
export const PHONE_TIMEOUT_MS = 60_000;

export type PhoneRequest =
  /** First message on every connection. The Mac answers `welcome` + `sessions`. */
  /** `locale`: the language the Mac should use for text it sends to this phone (default English). */
  | { type: 'hello'; app: string; version: string; locale?: UiLocale; features?: PhoneFeature[] }
  | { type: 'heartbeat' }
  | { type: 'list_sessions'; reqId: string }
  /** `before`: return events older than this seq (only when the last history was `stable`). */
  | { type: 'read_session'; reqId: string; sessionId: string; limit?: number; before?: number }
  /**
   * The session whose detail screen is open (null = none). Its history is pushed when it changes.
   * `have`: what the phone already holds of it (`describeHistory`), so the first push is only
   * what changed (a `from` delta, or a full window with `reset`).
   */
  | { type: 'watch_session'; sessionId: string | null; have?: string }
  /**
   * Send a user message. `clientMsgId` makes retries safe: the Mac answers a
   * repeated id with the first result instead of sending again.
   * mode 'now' steers a running Orca or Codex turn instead of queueing behind it.
   */
  | {
      type: 'send_message';
      reqId: string;
      sessionId: string;
      text: string;
      mode?: 'queue' | 'now';
      clientMsgId: string;
      /** Uploaded images (`upload_image` ids) to send with the text. */
      images?: string[];
    }
  /** Answer a pending question: question text -> chosen label(s) (multi-select joined with ", ") or free text. */
  | { type: 'answer'; reqId: string; sessionId: string; pendingId: string; answers: Record<string, string> }
  /** Approve or reject a pending plan / permission. `message` is shown to the agent on reject. */
  | { type: 'decide'; reqId: string; sessionId: string; pendingId: string; allow: boolean; message?: string }
  | { type: 'list_targets'; reqId: string; refresh?: boolean }
  /** Start a task. Answered with action_result whose `detail` is the new session id (when known). */
  | {
      type: 'create_session';
      reqId: string;
      clientMsgId: string;
      target: { source: 'orca'; workspaceId: string; agent: string } | { source: 'antigravity' } | { source: 'codex'; workspaceId: string };
      prompt: string;
      /** A `ModelOption.id` from the targets, and one of its efforts. */
      model?: string;
      effort?: string;
    }
  /** Ask the agent to stop its current turn (Orca chats: a steering message). */
  | { type: 'stop_session'; reqId: string; sessionId: string }
  | { type: 'session_changes'; reqId: string; sessionId: string }
  /** One changed file's diff (git) or one artifact's text. */
  | { type: 'read_change'; reqId: string; sessionId: string; path: string }
  /** The Mac's self-check. `refresh`: run it now instead of returning the last result. */
  | { type: 'health'; reqId: string; refresh?: boolean }
  /** One image of a session, downscaled on the Mac. Answered with `image` or `error`. */
  | { type: 'read_image'; reqId: string; sessionId: string; image: ImageRef }
  /** An HTML page an Orca chat reply shows inline (`::orca-visual{file=…}`), by its file name. */
  | { type: 'read_visual'; reqId: string; sessionId: string; file: string }
  /** What the phone can change about a session. Answered with `session_options`. */
  | { type: 'session_options'; reqId: string; sessionId: string }
  /** Changes one session option ('plan': 'true' | 'false'). Answered with `session_options` or `error`. */
  | { type: 'set_session_option'; reqId: string; sessionId: string; key: 'model' | 'effort' | 'plan'; value: string }
  /**
   * A piece of an image for a later message: `data` is base64 of the bytes at `offset` (pieces in
   * order, at most UPLOAD_CHUNK_BYTES each); `total` is the image's size. Answered with action_result.
   */
  | { type: 'upload_image'; reqId: string; uploadId: string; offset: number; total: number; data: string; mimeType: 'image/jpeg' | 'image/png' }
  /** Compacts the conversation (Claude's /compact). Answered with action_result. */
  | { type: 'compact_session'; reqId: string; sessionId: string }
  /** Renames the session. Answered with action_result. */
  | { type: 'rename_session'; reqId: string; sessionId: string; name: string }
  /** Marks the session read or unread (Orca chats: in Orca too). Answered with action_result. */
  | { type: 'mark_read'; reqId: string; sessionId: string; read: boolean };

export type MacMessage =
  | {
      type: 'welcome';
      machineId: string;
      machineName: string;
      daemonVersion: string;
      serverTime: number;
    }
  /** Full session list. `rev` increases with every change. */
  | { type: 'sessions'; reqId?: string; rev: number; sessions: Session[]; errors: SourceError[] }
  /** Changes since `baseRev`. If the phone does not hold `baseRev`, it sends `list_sessions`. */
  | { type: 'sessions_patch'; baseRev: number; rev: number; upserts: Session[]; removed: string[]; errors: SourceError[] }
  /**
   * History of one session. Without `before`: the newest window. With `before`
   * (answer to a page request): events older than it. `stable`: seqs are stable
   * across reads, so the phone may merge pages; otherwise replace.
   */
  | {
      type: 'history';
      reqId?: string;
      sessionId: string;
      events: SessionEvent[];
      hasMore?: boolean;
      before?: number;
      stable?: true;
      /**
       * A delta (rich-history phones, stable histories only): `events` replace what the phone holds
       * from this seq on; older events stay.
       */
      from?: number;
      /** The phone's copy (`watch_session.have`) could not be continued: replace all of it. */
      reset?: true;
    }
  | { type: 'targets'; reqId: string; targets: LaunchTargets }
  | { type: 'changes'; reqId: string; sessionId: string; changes: SessionChanges }
  /** `image`: text is a data: URL (JPEG, downscaled on the Mac). */
  | { type: 'change_text'; reqId: string; sessionId: string; path: string; format: 'diff' | 'markdown' | 'text' | 'image'; text: string; truncated?: true }
  /** Outcome of send_message / answer / decide / create_session / stop_session. */
  | { type: 'action_result'; reqId: string; ok: boolean; error?: string; detail?: string }
  /** Answer to every `heartbeat`, so the phone knows the whole path to the Mac works. */
  | { type: 'heartbeat_ack'; serverTime: number }
  /** Self-check result: on hello, when the problems change, and as the answer to `health`. */
  | ({ type: 'health'; reqId?: string } & HealthReport)
  | { type: 'session_options'; reqId?: string; sessionId: string; options: SessionOptions }
  /** Answer to `read_image`: a JPEG data URL (at most MAX_IMAGE_EDGE px on the long side) and its size in px. */
  | { type: 'image'; reqId: string; sessionId: string; dataUrl: string; width: number; height: number }
  /**
   * Answer to `read_visual`: the page as written, and its images next to it (`src` as the page
   * writes it; `path` to fetch with `read_image`, the same reference the transcript's Markdown uses).
   */
  | { type: 'visual'; reqId: string; sessionId: string; file: string; html: string; images: { src: string; path: string }[] }
  | { type: 'error'; reqId?: string; message: string };

/** Upstash pub/sub channel the Mac daemon subscribes to. */
export const macChannel = (machineId: string) => `to:mac:${machineId}`;

/** Upstash pub/sub channel the relay subscribes to for one phone connection. */
export const phoneChannel = (deviceId: string) => `to:phone:${deviceId}`;

/** Redis key holding a paired device record. */
export const deviceKey = (deviceId: string) => `device:${deviceId}`;

/** Stored under `deviceKey(deviceId)` as JSON. */
export interface DeviceRecord {
  machineId: string;
  /** Hex SHA-256 of the device bearer token. The token itself is never stored. */
  tokenHash: string;
  name: string;
  createdAt: number;
  /** Set once the Mac accepted the pairing proof; before that the record expires in 10 minutes. */
  pairedAt?: number;
}

/** Default public relay endpoint for phones. */
export const DEFAULT_RELAY_URL = 'wss://agent-relay.site/api/ws';

// ---------------------------------------------------------------------------
// Phone <-> relay WebSocket frames (JSON text frames)
// ---------------------------------------------------------------------------

export type PhoneToRelay =
  /** Must be the first frame on a relay connection. */
  | { t: 'auth'; deviceId: string; token: string }
  /** Opaque payload for the Mac. */
  | { t: 'msg'; d: string }
  /** Connectivity probe without auth (V5). The relay echoes it back. */
  | { t: 'echo'; n: number; c: number };

export type RelayToPhone =
  | {
      t: 'ready';
      connId: string;
      region: string;
      /** Milliseconds from now when the client should open a replacement connection. */
      reconnectInMs: number;
    }
  /** Opaque payload from the Mac, forwarded verbatim. */
  | { t: 'msg'; d: string }
  /**
   * Whether the Mac daemon is subscribed, judged by Upstash's PUBLISH receiver
   * count. Sent after `ready` and whenever a forward finds no receiver.
   */
  | { t: 'mac'; online: boolean }
  | { t: 'echo'; n: number; c: number; s: number; region: string }
  /** The relay is about to close this connection (max duration). */
  | { t: 'bye'; reason: string }
  | { t: 'error'; code: RelayErrorCode; message: string };

export type RelayErrorCode = 'bad_frame' | 'unauthorized' | 'auth_timeout' | 'upstream';

// ---------------------------------------------------------------------------
// Relay -> Mac messages (published to `macChannel(machineId)` as JSON)
// ---------------------------------------------------------------------------

export type RelayToMac =
  /** A phone connection authenticated. `from` is verified by the relay. */
  | { k: 'open'; from: string; connId: string; ts: number }
  /** A phone connection closed. */
  | { k: 'close'; from: string; connId: string; ts: number }
  /** Opaque payload from the phone. */
  | { k: 'msg'; from: string; connId: string; ts: number; d: string };

// The Mac publishes `RelayToPhone` frames of type `msg` to `phoneChannel(deviceId)`;
// the relay forwards them to the phone verbatim.

export * from './history-sync';
