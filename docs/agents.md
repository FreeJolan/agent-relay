# Agents

## Claude Code in Orca

[Orca](https://github.com/stablyai/orca) 1.4.290 or newer (the `orca agent list / read / send` commands).

- **Sessions** come from `orca agent list`. Chats can receive messages; agents running in Orca terminals are read-only.
- **History** is read from Claude Code's own transcript (`~/.claude/projects/…/<session>.jsonl`), found through Orca's session database, so the phone sees every message and tool call, paged backwards as you scroll up. The phone shows it the way Orca's desktop chat does: a finished turn folds behind "Worked for 1m 3s" with the final answer and the files it changed below; consecutive tool calls form one line ("Read 3 files and ran 2 commands") that opens to each command and its output, edit diffs and task lists; reasoning shows as "Thought for 4s"; context compaction and interruptions are marked.
- **Images** pasted into the chat, images a tool returned (a screenshot, an image file Claude read) and images a reply links with Markdown (`![](docs/shot.png)`, inside the workspace) show inline; the Mac sends each one on request as a JPEG of at most 1280 px.
- **Pages** a reply shows inline on the desktop (`::orca-visual{file="shots.html" title="…"}`: an HTML page in the chat's scratch folder, `~/Library/Application Support/orca/chat-scratch/<sha256(session id)[:32]>/`, with the images it names next to it) show as the page's title, headings and screenshots, and "Open the full page" opens the page itself. The app runs it under Orca's own policy: once it holds the chat's images, no scripts and no network at all; otherwise only a few pinned script CDNs. It never navigates; web links open in the browser after you confirm.
- **Sending** uses `orca agent send`: a message queues behind the current turn, or "Steer now" (`--now`) joins the running turn. Messages appear in Orca as your own. Messages with **images** (photos or the camera on the phone, downscaled to 1600 px) go through Orca's own runtime RPC (see below), as image attachments of the message.
- **Session options** through Orca's local runtime RPC (the same socket and protocol the `orca` CLI uses, `~/Library/Application Support/orca/orca-runtime.json`): the chat's model, effort and plan mode can be changed from the phone; slash commands and skills are offered while typing `/`; the conversation can be compacted (`/compact`) and renamed.
- **Questions and approvals:** `agent-relay hooks install` adds a `PermissionRequest` hook to `~/.claude/settings.json` (Orca sessions only). `AskUserQuestion`, `ExitPlanMode` and other permission prompts show on the phone while the desktop prompt stays usable; whichever answers first wins.
- **New task:** `orca agent launch --surface chat` in a workspace you pick, with an optional model and effort (`--model`, `--effort`; the models come from `orca agent models`).
- **Stop:** Orca's own Stop (an interrupt of the running turn) through the runtime RPC. If Orca's RPC can't be reached, the phone falls back to a "stop now" message with `--now`, and the agent ends its turn after the current step.
- **Changes:** the session's worktree: uncommitted files with line counts, a per-file diff, and the last commits.
- **Read and unread:** Orca's own state, so the phone and the desktop agree. The daemon reads the desktop's verdict from `worktree.ps` (Orca publishes it while one of its own phone apps is paired) or, without one, applies Orca's rule to its read marks (`agentActivity.marks`: a turn that began after the chat was last read). It is counted the way the desktop shows it: only turns Orca's Activity inbox lists count (finished, or waiting on you; a running turn counts once it ends, a stopped one never), and a chat put to sleep is not unread (its record in Orca's `agent-session-domain.db` carries `sleptAt` until the next message wakes it, and a sleeping workspace is hidden from the sidebar), unless it was marked unread by hand. Opening a chat on the phone, or marking it read or unread, goes through `agentActivity.setRead`, the call Orca's own app makes; marking unread needs Orca's window to be open.

Messages to agents in Orca terminals are not supported: typing into a terminal whose agent has exited would run the text in the shell.

## Antigravity

The Antigravity desktop app must be running for sending, stopping and new tasks; history works either way.

- **Sessions** come from `~/.gemini/antigravity/conversation_summaries.db` (opened read-only); **history** from each conversation's `transcript.jsonl`.
- **Sending:** `agent-relay hooks install` adds a sidecar (`~/.gemini/config/sidecars/agent-relay/`) that posts phone messages with `agentapi send-message --as-user`, so they are recorded as your own messages. Without the sidecar they arrive as system messages. The model the phone picked (a model and thinking level from the app's own list, e.g. `gemini-4-neon-low`) goes with each message (`--model`). Messages with images are sent through the app's language server (`SendUserCascadeMessage`), which saves them in the conversation like an upload from the desktop.
- **Questions:** a `PreToolUse` hook for `ask_question` in `~/.gemini/config/hooks.json`. It holds a question for the phone only while nobody has used the Mac for 2 minutes and gives it back to the desktop the moment someone does. Set `"antigravityHold": "always"` in `~/.agent-relay/config.json` to always hold.
- **New task:** `agentapi new-conversation` through the running app, with an optional model and thinking level.
- **Stop:** `CancelCascadeInvocation` on the app's language server, the same call as its stop button.
- **Artifacts:** the conversation's Markdown documents and browser screenshots (images are downscaled to 1080 px JPEG).
- **Images** you uploaded and screenshots its steps took show in the conversation, like Claude's; so do the model's reasoning and which model answered.
- **Read and unread:** Antigravity's own state, so the phone and the desktop agree. The app keeps it per conversation in `~/.gemini/antigravity/annotations/<id>.pbtxt` (`last_user_view_time`, set whenever the conversation is on screen; `marked_as_unread`; `archived`), and the daemon applies the app's rule: unread when marked unread, or changed (in whole seconds) after it was last viewed. Archived conversations, ones still finishing background work (`not_fully_idle` in the summaries database) and proactive suggestions nobody acted on don't count. The phone changes it the way the desktop does, through the app's `UpdateConversationAnnotations`: a conversation open on the phone is recorded as viewed (up to what the phone was sent, and when it leaves the conversation or goes to the background), opening one marked unread marks it read, and marking read or unread does what the app's menu does. While Antigravity is closed, these changes wait in `~/.agent-relay/read-state.json` and are handed over once it runs, unless the conversation's marks changed in the app since.

## Codex desktop (read-only)

The 40 most recently updated threads from `~/.codex/session_index.jsonl`, with their history from the rollout files in `~/.codex/sessions/` (including images pasted into a thread), the status from the last `task_started` / `task_complete`, and changes for the thread's folder when it is a git repository.

Codex has no read state of its own, so the daemon keeps one in `~/.agent-relay/read-state.json`: a thread is unread when it changed after a phone last opened it (or was marked unread). Threads from before the first run count as read.

Posting into a Codex thread would be possible: `codex queue --thread <id> --message <text>` puts a message on the thread's queue, and whichever app server next loads the thread runs it. It is not built because a turn run while the desktop app is closed would run headless with the thread's own permissions.

## Hooks

`npm run agent-relay -- hooks install|uninstall|status` adds or removes only Agent Relay's own entries and backs up every file it changes to `~/.agent-relay/backups/` first. The hook commands do nothing (and never block the agent) when the daemon is not running.
