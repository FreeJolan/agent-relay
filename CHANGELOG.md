# Changelog

What changed in each release of the app and the Mac daemon (they share one version). The app shows these notes before you update and under Settings → Updates → Changelog. 中文：[CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md).

## 0.10.2 — 2026-12-30

- **Codex browser control works again when you launch the app through Agent Relay.** For tasks that need the browser, start the conversation on your Mac and continue it from your phone.
- Antigravity now opens history from both the desktop app and the CLI. Conversations with no messages open empty without an error.
- Update the Mac daemon for both fixes. To use phone controls, quit ChatGPT or Codex completely and run `npm run codex` in the Agent Relay folder.

## 0.10.1 — 2026-12-29

- **Android picks the faster download when you tap Update.** The app requests the same small part of the APK from the main site and its mirror, then keeps the first valid result. If the connection stalls, the other server can pick up where it stopped.
- The app checks the complete file against the release checksum before opening the installer. Automatic update checks still fetch only the release notes and version information.

## 0.10.0 — 2026-12-29

- **Continue a Codex desktop conversation from your phone.** Start a task in a local project, send text or images, queue a message, or steer or stop the current turn. You can also answer questions and approve a command once.
- Read marks sync with Codex while connected. When you close the desktop app, you can still browse recent conversations.
- Update the Mac daemon and the phone app. On your Mac, quit ChatGPT or Codex and run `npm run codex` from the Agent Relay folder each time you want phone controls. Opening the desktop app normally gives you read-only access.

## 0.9.4 — 2026-12-11

- **Antigravity's unread conversations match the desktop**: the phone now goes by Antigravity's own read state instead of keeping its own. A conversation you read in Antigravity on the Mac is no longer unread on the phone, and reading one on the phone, or marking it read or unread, does the same in Antigravity. Conversations count the way Antigravity counts them: archived ones and ones still finishing work in the background don't. While Antigravity is closed, what you do on the phone is passed on once it opens.

## 0.9.3 — 2026-12-10

- **Pages that Claude shows in Orca now show on the phone**: when a reply in an Orca chat includes a page (Orca shows it inline on the desktop: screenshots, charts, tables), the phone shows its title, headings and screenshots in the conversation, and "Open the full page" shows the whole page. Web links in it open in the browser after you confirm. On an older app, the screenshots still show; for the rest it says the page is in Orca on the Mac.
- A chat's preview in the session list no longer shows the page's raw markup line.

## 0.9.2 — 2026-12-10

- **Unread counts match Orca's desktop**: a Claude chat in Orca no longer counts as unread while its turn is still running (it does once the turn ends unseen), after you stopped it, or after it was put to sleep in Orca (Sleep takes its workspace out of the desktop sidebar), unless you marked it unread yourself. A chat put to sleep counts again once a new message wakes it.

## 0.9.1 — 2026-12-10

- **Messages show up the moment you send them**: the message box empties and your message is in the conversation at once, marked "Sending…", while the Mac delivers it. Once the agent has it, the turn shows as working right away; a message sent while the agent is busy says it is queued (or sent into the current turn).
- **A failed send stays in the conversation** with the reason, and Retry, Edit or Delete. Retry now really sends again (before, it could repeat the first failure).
- Marking a session read or unread, picking a model, effort or plan mode, renaming and stopping take effect on screen at once, and go back if the Mac refuses.
- After you send or stop, the Mac checks the session again within a second instead of on its next round, so the status and the agent's first steps show up sooner.
- Stopping a Claude chat whose turn had just ended no longer sends it a "stop now" message (which started a turn of its own).
- A message to Antigravity while it is closed says so, instead of showing a long command line.

## 0.9.0 — 2026-12-09

- **Read and unread**: sessions with something new show a blue dot and a bold title, and the "Unread" filter lists them. Claude chats in Orca share Orca's own unread state: reading a chat on the phone clears it on the desktop, and the other way round. For Antigravity and Codex the Mac keeps track. Long-press a session to mark it read or unread.
- **Conversations open faster**: the phone keeps the conversations you opened recently and shows them at once, even after the app restarts, while the Mac sends only what changed. A first visit shows the conversation's outline instead of a spinner, and images keep their size while they load.
- **Steadier connection**: a message to the phone stuck on a dropped network connection is retried after a few seconds instead of holding up everything behind it for minutes, and the Mac notices a dead connection sooner while the app is open.

## 0.8.1 — 2026-12-09

- **What's new, in the app**: when an update is available, Settings shows what changed since your version, and Settings → Updates → Changelog lists every release. After an update, the home screen offers a look at what's new.
- The back button shows as soon as Settings, the self-check and other pages open (it sometimes appeared only seconds later, or not at all).

## 0.8.0 — 2026-12-09

- **Send images** from your photos or the camera, up to six per message, to Claude in Orca and to Antigravity.
- **Pick the model** of a conversation, and the effort or thinking level, from chips under the message box. Plan mode for Orca chats.
- **Slash commands and skills**: typing `/` suggests the agent's commands; the + menu lists them all.
- **/compact and Rename** in the conversation menu.
- **Stop** now interrupts an Orca chat the way Orca's own Stop button does.
- **New task** can start with a chosen model.
- History shows images pasted into Codex threads, Claude's task tools, and Antigravity's reasoning and model.
- Screens no longer scroll under Android's navigation bar.

## 0.7.0 — 2026-12-09

- **Redesigned app**: conversations look like Orca's desktop chat. A finished turn folds into "Worked for 1m 3s" with the answer and changed files below; tool calls are grouped into one line you can open; reasoning, diffs and task lists show where they happened.
- **Images**: images you pasted, screenshots a tool took and images in replies show inline and open full screen.
- New look throughout: a message box with send and stop, bottom sheets, light and dark themes.

## 0.6.4 — 2026-12-08

- iPhone: updates come from TestFlight, so the app no longer offers one before TestFlight has it.
- A failed update check is retried the next time the app opens.

## 0.6.3 — 2026-12-08

- Android updates download in pieces and continue where they stopped after a dropped connection; the browser is offered as a fallback.

## 0.6.2 — 2026-12-08

- Antigravity: new conversations show up right away, artifact links in replies open on the phone, and task lists show their checkboxes.
- After the Mac removes this phone, every screen returns to pairing.
- The Mac's command line speaks Chinese when the terminal does.

## 0.6.1 — 2026-12-08

- Plans to approve are shown as formatted text.
- Dates follow the app's language.

## 0.6.0 — 2026-12-08

- First open-source release: watch and drive Claude Code in Orca chats and Antigravity from your phone, answer their questions, approve plans, start new tasks, stop runs and review changes; Codex threads read-only. End-to-end encrypted through a relay you host.
