/**
 * Text the daemon shows to people: self-check results, errors sent to the phone, CLI output.
 *
 * Functions produce `Text` (plain text, or a message key with params) and the edge renders it:
 * the service in the locale the phone said in `hello`, the CLI in the terminal's locale.
 * Text for agents (stop requests, answers relayed from the phone) is always English.
 */
import { createTranslator, resolveLocale, type Locale, type Params } from '@agent-relay/i18n';

const en = {
  // Self-check groups and summary (CLI)
  'group.mac': 'This Mac',
  'group.network': 'Network',
  'group.orca': 'Orca',
  'group.antigravity': 'Antigravity',
  'group.codex': 'Codex',
  'report.ok': 'All good',
  'report.problems': '{count} problems ({severe} severe)',
  'report.problems_one': '{count} problem ({severe} severe)',

  // Durations
  'duration.minutes': '{count} min',
  'duration.hoursMinutes': '{hours} h {minutes} min',
  'duration.days': '{count} days',
  'duration.days_one': '{count} day',
  'list.separator': '; ',

  // Self-check labels
  'check.internal': 'Self-check error',
  'check.config': 'Configuration',
  'check.daemon': 'Daemon',
  'check.hooksServer': 'Question forwarding',
  'check.devices': 'Paired phones',
  'check.upstash': 'Upstash',
  'check.macChannel': 'Daemon online',
  'check.relay': 'Relay',
  'check.orca': 'Orca',
  'check.orcaVersion': 'Orca {version}',
  'check.sessionList': 'Sessions',
  'check.send': 'Sending messages',
  'check.chatHistory': 'Chat history',
  'check.answerQuestions': 'Answering from the phone',
  'check.antigravity': 'Antigravity',
  'check.antigravityVersion': 'Antigravity {version}',
  'check.conversations': 'Conversations',
  'check.conversationHistory': 'Conversation history',
  'check.sendAsYou': 'Sending as you',
  'check.codex': 'Codex',
  'check.codexThreads': 'Codex threads',
  'check.threadHistory': 'Thread history',

  // Self-check fixes
  'fix.init': 'npm run agent-relay -- init --env-file apps/relay/.env.local',
  'fix.install': 'npm run agent-relay -- install',
  'fix.restart': 'npm run agent-relay -- install (restarts the daemon)',
  'fix.hooks': 'npm run agent-relay -- hooks install',
  'fix.pair': 'npm run agent-relay -- pair',
  'fix.network': 'Check the network or proxy settings',
  'fix.relayNetwork': 'Check the network; open {url} on the phone to see whether it loads',
  'fix.openOrca': 'Open Orca',
  'fix.restartOrca': 'Restart Orca and try again',
  'fix.orcaSlow': 'This happens while the Mac is busy; if it stays slow, restart Orca',
  'fix.updateOrca': 'Check for updates in Orca',
  'fix.updateRelay': 'Update Agent Relay',
  'fix.openAntigravity': 'Open Antigravity',
  'fix.restartAntigravity': 'Restart Antigravity',

  // Self-check details: this Mac
  'detail.daemonUptime': '{version}, running for {uptime}',
  'detail.daemonRunning': '{version} running (pid {pid})',
  'detail.daemonNotInstalled': 'Not installed as a login item, so phones cannot reach this Mac',
  'detail.daemonNotRunning': 'Installed but not running; see ~/Library/Logs/agent-relay/daemon.log',
  'detail.daemonOtherCheckout': 'runs the code in another folder ({path})',
  'detail.daemonNotInteractive': 'not set to interactive priority, so macOS throttles it and lists get slow',
  'detail.daemonOutdated': 'running {running} while the code is {current}; restart it',
  'detail.hooksServerDown': "The daemon's local endpoint did not start: questions and approvals on the Mac won't reach the phone",
  'detail.hooksServerUnreachable': "Can't reach the daemon's local endpoint: questions and approvals on the Mac won't reach the phone",
  'detail.hooksServerPort': 'Local port {port}',
  'detail.devicesNone': 'No phone is paired yet',
  // Network
  'detail.ms': '{ms} ms',
  'detail.macChannelOk': 'Receiving requests from phones',
  'detail.macChannelDown': 'The daemon is not subscribed to Upstash: phones will show "The Mac is not responding"',
  'detail.relayOk': '{region} · {ms} ms',
  'detail.httpStatus': 'HTTP {status}',
  // Orca
  'detail.running': 'Running',
  'detail.orcaNotInstalled': 'Orca is not installed on this Mac',
  'detail.orcaUnused': 'No Orca data for this user',
  'detail.orcaCliFailed': 'The Orca command line failed: {error}',
  'detail.orcaTooOld': 'Version {min} or newer is needed to read and send from the phone',
  'detail.orcaNotRunning': "Not open: Orca sessions won't show on the phone and messages can't be sent",
  'detail.orcaUnreachable': "Can't reach Orca: {error}",
  'detail.orcaList': 'Chats: {chats} ({running} running) · terminal agents: {terminals} (read-only) · {seconds} s',
  'detail.orcaSlow': '{detail}: Orca is slow to answer, so the list on the phone will lag',
  'detail.orcaListFailed': "Can't read: {error}",
  'detail.sendOk': 'Queued sending and "steer now" both work',
  'detail.sendChanged': "Orca's send command changed; sending from the phone may fail",
  'detail.sendUnavailable': "Orca's send command is unavailable: {error}",
  'detail.noClaudeChats': 'No Claude chats',
  'detail.historyOk': 'Full history readable (with tool details), e.g. "{title}"',
  'detail.historyUnparsable': 'The Claude transcript of "{title}" parses to nothing: the format may have changed, so the phone shows no history',
  'detail.historyUnlinked':
    "None of the recent Claude chats map to a transcript file (Orca's data format may have changed): history shows only the newest 100 entries, without tool details",
  'detail.claudeSettingsUnreadable': "Can't read ~/.claude/settings.json: {error}",
  'detail.claudeHookMissing': "The hook is not installed: Claude's questions and plan approvals won't appear on the phone",
  'detail.hookNodeMissing': "The Node the hook runs ({path}) no longer exists, so questions won't reach the phone",
  'detail.claudeHookOk': "Claude's questions and plan approvals also appear on the phone",
  // Antigravity
  'detail.agNotInstalled': 'Antigravity is not installed on this Mac',
  'detail.agUnused': 'No Antigravity data for this user',
  'detail.agNotRunning': "Not open: the phone can read history, but sending, stopping and new tasks don't work",
  'detail.agDbMissing': "Antigravity's session database is missing (~/.gemini/antigravity/conversation_summaries.db)",
  'detail.agList': 'Conversations: {count} ({running} running)',
  'detail.agListFailed': "Can't read (Antigravity's data format may have changed): {error}",
  'detail.agHistoryUnknown': 'The steps of "{title}" are all of unknown types: the format may have changed and history will be incomplete',
  'detail.agHistoryNone': "None of the recent conversations can be read (Antigravity's transcript format may have changed)",
  'detail.readableExample': 'Readable, e.g. "{title}"',
  'detail.agConfigUnreadable': "Can't read Antigravity's settings: {error}",
  'detail.agHookMissing': "The hook is not installed: Antigravity's questions won't appear on the phone",
  'detail.agHookNodeMissing': 'The Node the hook runs ({path}) no longer exists',
  'detail.agHookOk': 'After 2 minutes away from the Mac, questions go to the phone',
  'detail.agHookAlways': 'Questions always go to the phone (antigravityHold: always)',
  'detail.sidecarMissing': 'The plugin is not installed: messages from the phone show as system messages',
  'detail.sidecarNodeMissing': 'The Node the plugin runs ({path}) no longer exists',
  'detail.agClosed': 'Antigravity is not open',
  'detail.sidecarOk': 'Messages from the phone are recorded as yours',
  'detail.sidecarDown': 'The plugin is not running: messages from the phone show as system messages',
  // Codex
  'detail.codexNone': 'No Codex sessions on this Mac',
  'detail.codexFailed': "Can't read (Codex's data format may have changed): {error}",
  'detail.codexLost': "The threads in the index have no transcript files (Codex's data format may have changed)",
  'detail.codexOk': 'Recent threads: {count} ({running} running), desktop connected',
  'detail.codexReadOnly': 'Recent threads: {count} ({running} running), read-only. Quit the desktop app and run npm run codex to enable controls.',
  'error.codexOffline': 'Codex desktop disconnected. Quit the app and reopen it with npm run codex.',
  'error.codexUnconfirmed': 'Codex did not confirm the request. Check the thread before trying again.',
  'error.codexRuntime': 'Codex: {detail}',
  'error.codexTurnEnded': 'The turn has ended. Send a new message instead.',
  'detail.codexUnparsable': '"{title}" reads as empty: the Codex transcript format may have changed',

  // Errors sent to the phone
  'error.emptyMessage': 'The message is empty',
  'error.messageTooLong': 'The message is too long (at most {max} characters)',
  'error.cannotSend': "This session can't receive messages from the phone",
  'error.emptyPrompt': 'Write what the agent should do',
  'error.promptTooLong': 'Too long (at most {max} characters)',
  'error.unknownTarget': 'Unknown target',
  'error.sessionNotFound': 'Session not found',
  'error.cannotStop': "This session can't be stopped from the phone",
  'error.noWorkspace': "This session's working folder is unknown",
  'error.unsupported': 'Not supported',
  'error.imageUnreadable': 'This image could not be read',
  'error.imageTooLarge': 'This image is too large to send',
  'error.notAnImage': 'Only images can be opened here',
  'error.imageNotFound': 'This image is no longer on the Mac',
  'error.visualNotFound': 'This page is no longer on the Mac',
  'error.visualTooLarge': 'This page is too large to open on the phone',
  'error.uploadInvalid': 'The image upload was interrupted. Try again.',
  'error.uploadMissing': 'An image of this message did not reach the Mac. Attach it again.',
  'error.tooManyImages': 'Too many images for one message',
  'error.noImagesHere': "This session can't take images from the phone",
  'error.optionUnsupported': "This session can't change that from the phone",
  'error.orcaRuntime': "Couldn't reach Orca on the Mac ({detail})",
  'error.orcaTimeout': "Orca didn't answer in time; the message may still arrive",
  'error.unreadNeedsDesktop': 'Orca can mark a chat unread only while its window is open on the Mac',
  'error.pendingGone': 'This was already handled on the Mac, or it timed out',
  'error.notAQuestion': 'This is not a question',
  'error.answerAll': 'Answer every question',
  'error.isAQuestion': 'This is a question; answer it instead',
  'error.unknownRequest': 'Unknown request: {type}',
  'error.clockSkew': "The phone's clock and the Mac's differ by more than 10 minutes.",
  'error.orcaStatus': 'Orca answered: {status}',
  'error.agNotRunning': 'Antigravity is not running',
  'error.agMarkFailed': "Antigravity didn't take it ({detail})",
  'error.invalidSessionId': 'Invalid session ID',
  'error.workspaceGone': 'Workspace not found; refresh and pick it again',
  'error.agentNotInstalled': '{agent} is not installed in Orca',
  'error.noSessionId': 'No session ID came back',
  'error.codexNoTranscript': 'No transcript found for this Codex thread',

  // Pairing (answered in the locale of the pair request)
  'pair.deviceMismatch': 'Device ID mismatch; scan the code again',
  'pair.alreadyUsed': 'This pairing code was already used; create a new one on the Mac',
  'pair.expired': 'The pairing code expired; run npm run agent-relay -- pair on the Mac again',
  'pair.badKey': "The phone's key is invalid; scan the code again",
  'pair.badProof': 'The pairing check failed; scan the code again',

  // Changes and artifacts
  'changes.noFolder': 'The workspace folder does not exist',
  'changes.notGit': 'This workspace is not a git repository',
  'changes.none': 'No changes',
  'changes.fileNotChanged': 'This file is not in the list of changes',
  'changes.binary': '(binary file)',

  // Orca chat visuals (HTML pages a reply shows inline on the desktop)
  'visual.open': 'Open the full page',
  'visual.onMac': 'Part of this page shows only in Orca on the Mac.',
  'visual.missing': 'This page is no longer on the Mac.',
  'changes.noArtifacts': 'This conversation has no artifacts yet',
  'changes.noArtifactsDocs': 'This conversation has no artifacts yet (documents or screenshots)',
  'changes.noSuchArtifact': 'No such artifact',

  // History labels
  'history.submitPlan': 'Submit plan',
  'history.todos': '{count} todos',
  'history.todos_one': '{count} todo',
  'history.image': '[image]',
  'history.interrupted': 'Interrupted',

  // CLI
  'cli.initDone': 'Created {path} (machine {machineId}, name {name}, relay {relay})',
  'cli.initUpdated': 'Updated {path} (machine {machineId}, name {name}, relay {relay})',
  'cli.pairScan': 'Scan with the Agent Relay app (valid 10 minutes, one phone). Or paste this code into the app:',
  'cli.pairPng': 'QR image: {path}',
  'cli.pairDaemonDown': 'Note: the daemon must be running to finish pairing (npm run agent-relay -- install).',
  'cli.paired': 'Paired with "{name}" ({deviceId}).',
  'cli.pairExpired': 'The pairing code expired.',
  'cli.noDevices': 'No paired phones.',
  'cli.device': '{deviceId}  {name}  paired {date}',
  'cli.revoked': 'Revoked {deviceId}',
  'cli.noSuchDevice': 'No such device: {deviceId}',
  'cli.installed': 'Installed and started {label}',
  'cli.uninstalled': 'Stopped and removed {label}',
  'cli.notInstalled': 'Not installed',
  'cli.nothingInstalled': 'Nothing installed',
  'hooks.bridges': 'Hook scripts -> {path}',
  'hooks.claudeAdded': 'Claude Code PermissionRequest hook added ({path})',
  'hooks.claudePresent': 'Claude Code PermissionRequest hook already present ({path})',
  'hooks.agAdded': 'Antigravity ask_question hook added ({path})',
  'hooks.agPresent': 'Antigravity ask_question hook already present ({path})',
  'hooks.sidecarEnabled': 'Antigravity sidecar enabled ({path})',
  'hooks.sidecarPresent': 'Antigravity sidecar already enabled ({path})',
  'hooks.claudeRemoved': 'Claude Code hook removed',
  'hooks.agRemoved': 'Antigravity hook removed',
  'hooks.sidecarDisabled': 'Antigravity sidecar disabled',
  'hooks.sidecarFilesRemoved': 'Antigravity sidecar files removed',
} as const;

export type MsgKey = Exclude<keyof typeof en, `${string}_one`>;

const zh: Partial<Record<keyof typeof en, string>> = {
  'group.mac': '本机',
  'group.network': '网络',
  'report.ok': '一切正常',
  'report.problems': '{count} 个问题（{severe} 个严重）',
  'duration.minutes': '{count} 分钟',
  'duration.hoursMinutes': '{hours} 小时 {minutes} 分',
  'duration.days': '{count} 天',
  'list.separator': '；',

  'check.internal': '自检出错',
  'check.config': '配置',
  'check.daemon': '守护进程',
  'check.hooksServer': '提问转发',
  'check.devices': '已配对手机',
  'check.macChannel': '守护进程在线',
  'check.relay': '中转服务',
  'check.sessionList': '会话列表',
  'check.send': '发消息',
  'check.chatHistory': '聊天历史',
  'check.answerQuestions': '手机回答提问',
  'check.conversations': '对话列表',
  'check.conversationHistory': '对话历史',
  'check.sendAsYou': '以你的身份发消息',
  'check.codexThreads': 'Codex 会话',
  'check.threadHistory': '会话历史',

  'fix.restart': 'npm run agent-relay -- install（重启守护进程）',
  'fix.network': '检查网络或代理设置',
  'fix.relayNetwork': '检查网络；在手机上打开 {url} 看能否访问',
  'fix.openOrca': '打开 Orca',
  'fix.restartOrca': '重启 Orca 后再试',
  'fix.orcaSlow': '电脑很忙时会这样；一直慢就重启 Orca',
  'fix.updateOrca': '在 Orca 里检查更新',
  'fix.updateRelay': '需要更新 Agent Relay',
  'fix.openAntigravity': '打开 Antigravity',
  'fix.restartAntigravity': '重启 Antigravity',

  'detail.daemonUptime': '{version}，已运行 {uptime}',
  'detail.daemonRunning': '{version} 在运行（pid {pid}）',
  'detail.daemonNotInstalled': '没有安装开机自启，手机连不上这台电脑',
  'detail.daemonNotRunning': '已安装但没有在运行，看日志：~/Library/Logs/agent-relay/daemon.log',
  'detail.daemonOtherCheckout': '跑的是另一个目录的代码（{path}）',
  'detail.daemonNotInteractive': '没有设为交互优先级，系统会限流，列表会很慢',
  'detail.daemonOutdated': '在跑 {running}，代码已是 {current}，需要重启',
  'detail.hooksServerDown': '守护进程的本地端口没有启动：电脑上的提问和审批不会转到手机',
  'detail.hooksServerUnreachable': '守护进程的本地端口连不上：电脑上的提问和审批不会转到手机',
  'detail.hooksServerPort': '本地端口 {port}',
  'detail.devicesNone': '还没有配对手机',
  'detail.macChannelOk': '正在接收手机的请求',
  'detail.macChannelDown': '守护进程没有订阅 Upstash：手机会显示“电脑没有响应”',
  'detail.running': '在运行',
  'detail.orcaNotInstalled': '这台电脑没有安装 Orca',
  'detail.orcaUnused': '当前用户没有 Orca 数据',
  'detail.orcaCliFailed': 'Orca 命令行运行失败：{error}',
  'detail.orcaTooOld': '需要 {min} 或更高版本才能在手机上看和发消息',
  'detail.orcaNotRunning': '没有打开：手机上看不到 Orca 的会话，也发不了消息',
  'detail.orcaUnreachable': '连不上 Orca：{error}',
  'detail.orcaList': '{chats} 个聊天（{running} 个在运行）、{terminals} 个终端 agent（只读） · {seconds} 秒',
  'detail.orcaSlow': '{detail}：Orca 响应慢，手机上的列表会延迟',
  'detail.orcaListFailed': '读不到：{error}',
  'detail.sendOk': '排队发送和“立即插话”都可用',
  'detail.sendChanged': 'Orca 的发送命令参数变了，手机发消息可能失败',
  'detail.sendUnavailable': 'Orca 的发送命令不可用：{error}',
  'detail.noClaudeChats': '没有 Claude 聊天',
  'detail.historyOk': '完整历史可读（含工具参数），例如“{title}”',
  'detail.historyUnparsable': '“{title}”的 Claude 记录解析不出内容：记录格式可能变了，手机上看不到历史',
  'detail.historyUnlinked': '最近的 Claude 聊天都找不到对应的记录文件（Orca 的数据格式可能变了）：历史只显示最新 100 条，没有工具参数',
  'detail.claudeSettingsUnreadable': '读不到 ~/.claude/settings.json：{error}',
  'detail.claudeHookMissing': '钩子没有安装：Claude 的提问和计划审批不会出现在手机上',
  'detail.hookNodeMissing': '钩子用的 Node（{path}）已经不存在，提问不会转到手机',
  'detail.claudeHookOk': 'Claude 的提问和计划审批会同时出现在手机上',
  'detail.agNotInstalled': '这台电脑没有安装 Antigravity',
  'detail.agUnused': '当前用户没有 Antigravity 数据',
  'detail.agNotRunning': '没有打开：手机上能看历史，但发消息、停止和新建任务用不了',
  'detail.agDbMissing': '找不到 Antigravity 的会话数据库（~/.gemini/antigravity/conversation_summaries.db）',
  'detail.agList': '{count} 个对话（{running} 个在运行）',
  'detail.agListFailed': '读不到（Antigravity 的数据格式可能变了）：{error}',
  'detail.agHistoryUnknown': '“{title}”的步骤类型都不认识：记录格式可能变了，历史会显示不全',
  'detail.agHistoryNone': '最近的对话都读不出记录（Antigravity 的记录格式可能变了）',
  'detail.readableExample': '可读，例如“{title}”',
  'detail.agConfigUnreadable': '读不到 Antigravity 的配置：{error}',
  'detail.agHookMissing': '钩子没有安装：Antigravity 的提问不会出现在手机上',
  'detail.agHookNodeMissing': '钩子用的 Node（{path}）已经不存在',
  'detail.agHookOk': '离开电脑 2 分钟后，提问会转到手机',
  'detail.agHookAlways': '提问总是转到手机（antigravityHold: always）',
  'detail.sidecarMissing': '插件没有安装：手机发的消息会显示成系统消息',
  'detail.sidecarNodeMissing': '插件用的 Node（{path}）已经不存在',
  'detail.agClosed': 'Antigravity 没有打开',
  'detail.sidecarOk': '手机发的消息会记成你自己发的',
  'detail.sidecarDown': '插件没有在运行：手机发的消息会显示成系统消息',
  'detail.codexNone': '没有 Codex 的会话记录',
  'detail.codexFailed': '读不到（Codex 的数据格式可能变了）：{error}',
  'detail.codexLost': '会话索引里的会话都找不到记录文件（Codex 的数据格式可能变了）',
  'detail.codexOk': '已连接 Codex 桌面端，最近 {count} 个会话中有 {running} 个在运行',
  'detail.codexReadOnly': '最近 {count} 个会话中有 {running} 个在运行。当前只读，退出桌面端后用 npm run codex 启动即可在手机上操作。',
  'error.codexOffline': '与 Codex 桌面端的连接已断开。退出桌面端后，用 npm run codex 重新启动。',
  'error.codexUnconfirmed': 'Codex 没有确认操作结果，请先查看会话，避免重复发送。',
  'error.codexRuntime': 'Codex 返回错误，{detail}',
  'error.codexTurnEnded': '这一轮已经结束，请重新发送消息。',
  'detail.codexUnparsable': '“{title}”读不出内容：Codex 的记录格式可能变了',

  'error.emptyMessage': '消息为空',
  'error.messageTooLong': '消息太长（上限 {max} 字）',
  'error.cannotSend': '这个会话不能从手机发消息',
  'error.emptyPrompt': '请写下要做的事',
  'error.promptTooLong': '内容太长（上限 {max} 字）',
  'error.unknownTarget': '未知的目标',
  'error.sessionNotFound': '找不到这个会话',
  'error.cannotStop': '这个会话不支持从手机停止',
  'error.noWorkspace': '不知道这个会话的工作目录',
  'error.unsupported': '不支持',
  'error.imageUnreadable': '这张图片读不出来',
  'error.imageTooLarge': '图片太大，无法发送',
  'error.notAnImage': '这里只能打开图片',
  'error.imageNotFound': 'Mac 上已经找不到这张图片',
  'error.visualNotFound': 'Mac 上已经找不到这个页面',
  'error.visualTooLarge': '这个页面太大，没法在手机上打开',
  'error.uploadInvalid': '图片上传中断了，请重试。',
  'error.uploadMissing': '这条消息的图片没有传到 Mac，请重新添加。',
  'error.tooManyImages': '一条消息里的图片太多了',
  'error.noImagesHere': '这个会话不能从手机发图片',
  'error.optionUnsupported': '这个会话不能从手机修改这一项',
  'error.orcaRuntime': '连不上 Mac 上的 Orca（{detail}）',
  'error.orcaTimeout': 'Orca 没有及时回应，消息可能稍后仍会送达',
  'error.unreadNeedsDesktop': 'Orca 的窗口在 Mac 上打开时才能把对话标为未读',
  'error.pendingGone': '这个问题已经在电脑上处理过，或已超时',
  'error.notAQuestion': '这不是一个提问',
  'error.answerAll': '请回答所有问题',
  'error.isAQuestion': '这是一个提问，请直接回答',
  'error.unknownRequest': '未知的请求：{type}',
  'error.clockSkew': '手机和电脑的时间相差超过 10 分钟。',
  'error.orcaStatus': 'Orca 返回：{status}',
  'error.agNotRunning': 'Antigravity 没有在运行',
  'error.agMarkFailed': 'Antigravity 没有接受这个操作（{detail}）',
  'error.invalidSessionId': '无效的会话 ID',
  'error.workspaceGone': '找不到这个工作区，请刷新后重选',
  'error.agentNotInstalled': 'Orca 里没有安装 {agent}',
  'error.noSessionId': '没有拿到会话 ID',
  'error.codexNoTranscript': '找不到这个 Codex 会话的记录',

  'pair.deviceMismatch': '设备 ID 不一致，请重新扫码',
  'pair.alreadyUsed': '这个配对码已经用过了，请在电脑上重新生成',
  'pair.expired': '配对码已过期，请在电脑上重新运行 npm run agent-relay -- pair',
  'pair.badKey': '手机的密钥无效，请重新扫码',
  'pair.badProof': '配对校验失败，请重新扫码',

  'changes.noFolder': '工作区目录不存在',
  'changes.notGit': '这个工作区不是 git 仓库',
  'changes.none': '没有改动',
  'changes.fileNotChanged': '这个文件不在改动列表里',
  'changes.binary': '（二进制文件）',

  // Orca 对话里的可视化页面
  'visual.open': '打开完整页面',
  'visual.onMac': '这个页面有部分内容只能在 Mac 上的 Orca 里看到。',
  'visual.missing': 'Mac 上已经找不到这个页面。',
  'changes.noArtifacts': '这个会话还没有产物',
  'changes.noArtifactsDocs': '这个会话还没有产物（文档或截图）',
  'changes.noSuchArtifact': '没有这个产物',

  'history.submitPlan': '提交计划',
  'history.todos': '{count} 项待办',
  'history.image': '[图片]',
  'history.interrupted': '已中断',

  'cli.initDone': '已创建 {path}（机器 {machineId}，名称 {name}，中转 {relay}）',
  'cli.initUpdated': '已更新 {path}（机器 {machineId}，名称 {name}，中转 {relay}）',
  'cli.pairScan': '用 Agent Relay App 扫码（10 分钟内有效，只能配对一台手机），或者把下面的配对码粘贴到 App 里：',
  'cli.pairPng': '二维码图片：{path}',
  'cli.pairDaemonDown': '注意：守护进程在运行才能完成配对（npm run agent-relay -- install）。',
  'cli.paired': '已和“{name}”配对（{deviceId}）。',
  'cli.pairExpired': '配对码已过期。',
  'cli.noDevices': '还没有配对的手机。',
  'cli.device': '{deviceId}  {name}  配对于 {date}',
  'cli.revoked': '已吊销 {deviceId}',
  'cli.noSuchDevice': '没有这台设备：{deviceId}',
  'cli.installed': '已安装并启动 {label}',
  'cli.uninstalled': '已停止并移除 {label}',
  'cli.notInstalled': '没有安装',
  'cli.nothingInstalled': '没有安装任何内容',
  'hooks.bridges': 'Hook 脚本 -> {path}',
  'hooks.claudeAdded': '已添加 Claude Code PermissionRequest hook（{path}）',
  'hooks.claudePresent': 'Claude Code PermissionRequest hook 已存在（{path}）',
  'hooks.agAdded': '已添加 Antigravity ask_question hook（{path}）',
  'hooks.agPresent': 'Antigravity ask_question hook 已存在（{path}）',
  'hooks.sidecarEnabled': '已启用 Antigravity sidecar（{path}）',
  'hooks.sidecarPresent': 'Antigravity sidecar 已启用（{path}）',
  'hooks.claudeRemoved': '已移除 Claude Code hook',
  'hooks.agRemoved': '已移除 Antigravity hook',
  'hooks.sidecarDisabled': '已停用 Antigravity sidecar',
  'hooks.sidecarFilesRemoved': '已删除 Antigravity sidecar 文件',
};

/** A message rendered later, in the reader's language. Params may themselves be messages. */
export interface Msg {
  key: MsgKey;
  params?: Record<string, string | number | Msg>;
}

/** Plain text (shown as it is), a message, or several (joined with the locale's separator). */
export type Text = string | Msg | Text[];

export function m(key: MsgKey, params?: Msg['params']): Msg {
  return params ? { key, params } : { key };
}

const translate = createTranslator<keyof typeof en>({ en, zh });

export function render(locale: Locale, text: Text): string {
  if (typeof text === 'string') return text;
  if (Array.isArray(text)) return text.map((part) => render(locale, part)).join(translate(locale, 'list.separator'));
  const params: Params = {};
  for (const [name, value] of Object.entries(text.params ?? {})) params[name] = typeof value === 'object' ? render(locale, value) : value;
  return translate(locale, text.key, params);
}

/** An error whose message is rendered in the reader's language; `message` is English. */
export class LocalizedError extends Error {
  constructor(readonly text: Msg) {
    super(render('en', text));
    this.name = 'LocalizedError';
  }
}

/** The text of a caught error in `locale` (localized errors are rendered, others keep their message). */
export function errorText(locale: Locale, err: unknown): string {
  if (err instanceof LocalizedError) return render(locale, err.text);
  return err instanceof Error ? err.message : String(err);
}

/** The terminal's language: AGENT_RELAY_LANG, then LC_ALL / LC_MESSAGES / LANG; English otherwise. */
export function cliLocale(env: NodeJS.ProcessEnv = process.env): Locale {
  return resolveLocale(env.AGENT_RELAY_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG);
}

/** "5 min", "2 h 3 min", "3 days". */
export function durationText(ms: number): Msg {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return m('duration.minutes', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return m('duration.hoursMinutes', { hours, minutes: minutes % 60 });
  return m('duration.days', { count: Math.floor(hours / 24) });
}

export type { Locale };
