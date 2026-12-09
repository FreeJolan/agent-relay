/**
 * Structured tool-call details for the phone (`ToolDetail`), so it can show calls the way the desktop
 * apps do: the command of a shell call, the diff of an edit, a task list, a plan. Every text field is
 * capped here; the phone shows what it gets.
 */
import type { ToolDetail } from '@agent-relay/protocol';
import { clip } from './types';

const MAX_DIFF_LINES = 400;
const MAX_DIFF_CHARS = 16_000;
const CONTEXT = 3;

const str = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

export interface Diff {
  diff: string;
  added: number;
  removed: number;
  truncated?: true;
}

/** Diff lines of `before` → `after` (LCS on lines), with up to 3 unchanged lines around each change. */
export function diffLines(before: string, after: string): string[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  // Common prefix/suffix first: most edits change a few lines in the middle.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const ops: string[] = [];
  if (midA.length * midB.length <= 250_000) {
    // LCS table over the changed middle.
    const n = midA.length;
    const m = midB.length;
    const table = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * (m + 1) + j] = midA[i] === midB[j] ? table[(i + 1) * (m + 1) + j + 1]! + 1 : Math.max(table[(i + 1) * (m + 1) + j]!, table[i * (m + 1) + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push(` ${midA[i]}`);
        i++;
        j++;
      } else if (table[(i + 1) * (m + 1) + j]! >= table[i * (m + 1) + j + 1]!) {
        ops.push(`-${midA[i++]}`);
      } else {
        ops.push(`+${midB[j++]}`);
      }
    }
    while (i < n) ops.push(`-${midA[i++]}`);
    while (j < m) ops.push(`+${midB[j++]}`);
  } else {
    for (const line of midA) ops.push(`-${line}`);
    for (const line of midB) ops.push(`+${line}`);
  }
  const lines = [...a.slice(0, start).map((l) => ` ${l}`), ...ops, ...a.slice(endA).map((l) => ` ${l}`)];
  // Keep CONTEXT unchanged lines around changes; mark the gaps.
  const keep = lines.map(() => false);
  lines.forEach((line, index) => {
    if (line[0] === ' ') return;
    for (let k = Math.max(0, index - CONTEXT); k <= Math.min(lines.length - 1, index + CONTEXT); k++) keep[k] = true;
  });
  const out: string[] = [];
  let skipped = false;
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (skipped && out.length) out.push('@@');
      skipped = false;
      out.push(line);
    } else skipped = true;
  });
  return out;
}

/** Joins diff parts (one per edit) and caps the result. */
export function buildDiff(parts: string[][]): Diff {
  const all: string[] = [];
  parts.forEach((part, i) => {
    if (i > 0 && part.length) all.push('@@');
    all.push(...part);
  });
  const added = all.filter((l) => l[0] === '+').length;
  const removed = all.filter((l) => l[0] === '-').length;
  let truncated = false;
  let lines = all;
  if (lines.length > MAX_DIFF_LINES) {
    lines = lines.slice(0, MAX_DIFF_LINES);
    truncated = true;
  }
  let diff = lines.map((l) => (l.length > 400 ? `${l.slice(0, 399)}…` : l)).join('\n');
  if (diff.length > MAX_DIFF_CHARS) {
    diff = diff.slice(0, diff.lastIndexOf('\n', MAX_DIFF_CHARS));
    truncated = true;
  }
  return { diff, added, removed, ...(truncated ? { truncated: true as const } : {}) };
}

/** The whole content of a written file, as added lines. */
export function writeDiff(content: string): Diff {
  const lines = content.replace(/\n$/, '').split('\n');
  return buildDiff([lines.map((l) => `+${l}`)]);
}

function todoStatus(value: unknown): 'pending' | 'in_progress' | 'completed' {
  if (value === 'completed' || value === 'done') return 'completed';
  if (value === 'in_progress') return 'in_progress';
  return 'pending';
}

function todos(items: unknown, textKeys: string[]): ToolDetail | undefined {
  if (!Array.isArray(items)) return undefined;
  const list = items.slice(0, 50).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const text = textKeys.map((k) => str(record[k])).find(Boolean);
    return text ? [{ text: clip(text, 300)!, status: todoStatus(record.status) }] : [];
  });
  return list.length ? { kind: 'todos', items: list } : undefined;
}

function questions(value: unknown): ToolDetail | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.slice(0, 10).flatMap((q) => {
    const record = (q ?? {}) as Record<string, unknown>;
    const question = str(record.question);
    if (!question) return [];
    const options = Array.isArray(record.options)
      ? record.options.slice(0, 20).flatMap((o) => {
          const label = typeof o === 'string' ? o : str((o as Record<string, unknown> | null)?.label);
          return label ? [clip(label, 200)!] : [];
        })
      : [];
    return [{ question: clip(question, 500)!, options }];
  });
  return list.length ? { kind: 'question', questions: list } : undefined;
}

/** Claude Code tools. */
export function claudeToolDetail(name: string, input: Record<string, unknown> = {}): ToolDetail | undefined {
  switch (name) {
    case 'Bash': {
      const command = str(input.command);
      if (!command) return undefined;
      const description = str(input.description);
      return { kind: 'shell', command: clip(command, 2_000)!, ...(description ? { description: clip(description, 300)! } : {}) };
    }
    case 'Read': {
      const path = str(input.file_path);
      return path ? { kind: 'read', path: clip(path, 500)! } : undefined;
    }
    case 'Edit': {
      const path = str(input.file_path);
      if (!path) return undefined;
      const diff = buildDiff([diffLines(String(input.old_string ?? ''), String(input.new_string ?? ''))]);
      return { kind: 'edit', path: clip(path, 500)!, ...diff };
    }
    case 'MultiEdit': {
      const path = str(input.file_path);
      if (!path || !Array.isArray(input.edits)) return undefined;
      const parts = input.edits.map((e) => {
        const edit = (e ?? {}) as Record<string, unknown>;
        return diffLines(String(edit.old_string ?? ''), String(edit.new_string ?? ''));
      });
      return { kind: 'edit', path: clip(path, 500)!, ...buildDiff(parts) };
    }
    case 'Write': {
      const path = str(input.file_path);
      if (!path) return undefined;
      return { kind: 'edit', path: clip(path, 500)!, write: true, ...writeDiff(String(input.content ?? '')) };
    }
    case 'Grep':
    case 'Glob': {
      const pattern = str(input.pattern);
      if (!pattern) return undefined;
      const path = str(input.path);
      return { kind: 'search', pattern: clip(pattern, 300)!, ...(path ? { path: clip(path, 500)! } : {}) };
    }
    case 'WebFetch':
      return str(input.url) ? { kind: 'web', url: clip(str(input.url), 1_000)! } : undefined;
    case 'WebSearch':
      return str(input.query) ? { kind: 'web', query: clip(str(input.query), 500)! } : undefined;
    case 'Task':
    case 'Agent': {
      const description = str(input.description) ?? str(input.prompt);
      if (!description) return undefined;
      const agentType = str(input.subagent_type);
      return { kind: 'agent', description: clip(description, 300)!, ...(agentType ? { agentType: clip(agentType, 100)! } : {}) };
    }
    case 'TodoWrite':
      return todosWithActive(input.todos);
    case 'AskUserQuestion':
      return questions(input.questions);
    case 'ExitPlanMode':
      return str(input.plan) ? { kind: 'plan', plan: clip(str(input.plan), 20_000)! } : undefined;
    case 'TaskCreate': {
      const subject = str(input.subject) ?? str(input.description);
      return { kind: 'task', op: 'create', ...(subject ? { subject: clip(subject, 300)! } : {}) };
    }
    case 'TaskUpdate': {
      const taskId = str(input.taskId) ?? (typeof input.taskId === 'number' ? String(input.taskId) : undefined);
      const status = str(input.status);
      const subject = str(input.subject);
      return { kind: 'task', op: 'update', ...(taskId ? { taskId: clip(taskId, 40)! } : {}), ...(status ? { status: clip(status, 40)! } : {}), ...(subject ? { subject: clip(subject, 300)! } : {}) };
    }
    case 'TaskList':
      return { kind: 'task', op: 'list' };
    case 'TaskGet': {
      const taskId = str(input.taskId) ?? (typeof input.taskId === 'number' ? String(input.taskId) : undefined);
      return { kind: 'task', op: 'get', ...(taskId ? { taskId: clip(taskId, 40)! } : {}) };
    }
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      if (!mcp) return undefined;
      const arg = ['query', 'pattern', 'url', 'command', 'path', 'file_path', 'description'].map((k) => str(input[k])).find(Boolean);
      return { kind: 'mcp', server: mcp[1]!, tool: mcp[2]!, ...(arg ? { arg: clip(arg, 300)! } : {}) };
    }
  }
}

/** TodoWrite: the item's text is `content`; while in progress, `activeForm` says what is happening. */
function todosWithActive(items: unknown): ToolDetail | undefined {
  if (!Array.isArray(items)) return undefined;
  const list = items.slice(0, 50).flatMap((item) => {
    const record = (item ?? {}) as Record<string, unknown>;
    const status = todoStatus(record.status);
    const text = str(record.content) ?? str(record.activeForm);
    const active = status === 'in_progress' ? str(record.activeForm) : undefined;
    return text ? [{ text: clip(text, 300)!, status, ...(active && active !== text ? { active: clip(active, 300)! } : {}) }] : [];
  });
  return list.length ? { kind: 'todos', items: list } : undefined;
}

/** Antigravity tools (2.38 names; older names fall back to the one-line summary). */
export function antigravityToolDetail(name: string, args: Record<string, unknown>): ToolDetail | undefined {
  const s = (key: string) => str(args[key]);
  switch (name) {
    case 'run_command':
      return s('CommandLine') ? { kind: 'shell', command: clip(s('CommandLine'), 2_000)! } : undefined;
    case 'read_file':
    case 'view_file':
      return s('Path') ?? s('AbsolutePath') ? { kind: 'read', path: clip(s('Path') ?? s('AbsolutePath'), 500)! } : undefined;
    case 'edit_file': {
      const path = s('Path') ?? s('TargetFile');
      if (!path) return undefined;
      return { kind: 'edit', path: clip(path, 500)!, ...buildDiff([diffLines(String(args.Target ?? ''), String(args.Replacement ?? ''))]) };
    }
    case 'write_file':
    case 'write_to_file': {
      const path = s('Path') ?? s('TargetFile');
      if (!path) return undefined;
      return { kind: 'edit', path: clip(path, 500)!, write: true, ...writeDiff(String(args.Content ?? args.CodeContent ?? '')) };
    }
    case 'search_web':
      return s('query') ? { kind: 'web', query: clip(s('query'), 500)! } : undefined;
    case 'read_url_content':
      return s('Url') ? { kind: 'web', url: clip(s('Url'), 1_000)! } : undefined;
    case 'grep_search':
      return s('Query') ? { kind: 'search', pattern: clip(s('Query'), 300)!, ...(s('SearchPath') ? { path: clip(s('SearchPath'), 500)! } : {}) } : undefined;
    case 'invoke_subagent': {
      const description = s('Role') ?? s('Prompt');
      return description ? { kind: 'agent', description: clip(description, 300)!, ...(s('TypeName') ? { agentType: clip(s('TypeName'), 100)! } : {}) } : undefined;
    }
    case 'update_steps':
      return todos(args.steps, ['title']);
    case 'ask_question':
      return questions(args.questions);
    default:
      return undefined;
  }
}
