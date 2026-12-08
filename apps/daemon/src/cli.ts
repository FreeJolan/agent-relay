/**
 * agent-relay CLI.
 *
 *   init --env-file <path> [--relay-url <url>]
 *                            store machine id, Upstash credentials and the relay URL in ~/.agent-relay/config.json
 *   pair [--name n] [--png f] show a one-time pairing QR code (10 minutes) and wait for the phone
 *   devices | revoke <id>    list / revoke paired phones
 *   run                      run the daemon in the foreground (what launchd runs)
 *   install | uninstall      manage the LaunchAgent
 *   hooks install|uninstall|status   Claude Code / Antigravity hooks + Antigravity sidecar (answer & send from the phone)
 *   status                   config + LaunchAgent state
 *   doctor [--json]          self-check: daemon, network, Orca / Antigravity / Codex, hooks (read-only)
 *   sessions [--json]        list sessions (read-only, no network)
 *   read <sessionId>         newest history of one session
 *
 * From a checkout: npm run agent-relay -- <command>
 */
import { parseArgs } from 'node:util';
import { encodeOffer } from '@agent-relay/crypto';
import type { Session } from '@agent-relay/protocol';
import { Upstash } from '@agent-relay/transport';
import QRCode from 'qrcode';
import { configPath, initConfig, loadConfig } from './config';
import { createPairing, DeviceStore, loadOrCreateIdentity, PAIRING_TTL_MS, revokeDevice } from './devices';
import { formatReport, renderReport, runDoctor } from './doctor';
import { cliLocale, m, render, type Text } from './i18n';
import * as integrations from './integrations';
import * as launchd from './launchd';
import { RelayService } from './service';
import { SessionRegistry } from './sessions';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean', default: false },
    limit: { type: 'string', default: '20' },
    'env-file': { type: 'string' },
    'relay-url': { type: 'string' },
    name: { type: 'string' },
    png: { type: 'string' },
  },
});

const [command, arg] = positionals;

function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60_000);
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

function row(s: Session): string {
  const where = s.project ? ` [${s.project}]` : '';
  return `${s.status.padEnd(14)} ${ago(s.lastActivityAt).padStart(4)}  ${s.id}\n${''.padEnd(20)}${s.title}${where}`;
}

/** CLI output follows the terminal's language (AGENT_RELAY_LANG, LC_ALL, LC_MESSAGES, LANG). */
const LOCALE = cliLocale();
function say(text: Text, out: (line: string) => void = console.log): void {
  out(render(LOCALE, text));
}

switch (command) {
  case 'init': {
    const envFile = values['env-file'];
    if (!envFile) throw new Error('usage: init --env-file <path> [--relay-url wss://<relay domain>/api/ws]');
    const { path, config, created } = initConfig(envFile, values['relay-url']);
    say(m(created ? 'cli.initDone' : 'cli.initUpdated', { path, machineId: config.machineId, name: config.machineName, relay: config.relayUrl ?? '—' }));
    break;
  }
  case 'pair': {
    const config = loadConfig();
    const redis = new Upstash(config.upstash);
    const offer = await createPairing(config, loadOrCreateIdentity(), redis, values.name ?? 'phone');
    const link = encodeOffer(offer);
    if (values.json) {
      console.log(JSON.stringify({ link, deviceId: offer.deviceId, expiresAt: offer.exp }));
    } else {
      console.log(await QRCode.toString(link, { type: 'terminal', small: true, errorCorrectionLevel: 'L' }));
      say(m('cli.pairScan'));
      console.log('');
      console.log(link + '\n');
    }
    if (values.png) {
      await QRCode.toFile(values.png, link, { errorCorrectionLevel: 'L', margin: 2, width: 512 });
      say(m('cli.pairPng', { path: values.png }), console.error);
    }
    if (!launchd.status().running) {
      say(m('cli.pairDaemonDown'), console.error);
    }
    const store = new DeviceStore();
    const deadline = Date.now() + PAIRING_TTL_MS;
    while (Date.now() < deadline) {
      const device = store.get(offer.deviceId);
      if (device) {
        say(m('cli.paired', { name: device.name, deviceId: device.deviceId }), console.error);
        process.exit(0);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    say(m('cli.pairExpired'), console.error);
    process.exit(1);
    break;
  }
  case 'devices': {
    const devices = new DeviceStore().all();
    if (values.json) console.log(JSON.stringify(devices, null, 2));
    else if (devices.length === 0) say(m('cli.noDevices'));
    else for (const d of devices) say(m('cli.device', { deviceId: d.deviceId, name: d.name, date: new Date(d.pairedAt).toLocaleString(LOCALE === 'zh' ? 'zh-CN' : 'en-US') }));
    break;
  }
  case 'revoke': {
    if (!arg) throw new Error('usage: revoke <deviceId>');
    const removed = await revokeDevice(new Upstash(loadConfig().upstash), new DeviceStore(), arg);
    say(m(removed ? 'cli.revoked' : 'cli.noSuchDevice', { deviceId: arg }));
    break;
  }
  case 'run': {
    const service = new RelayService(loadConfig());
    service.start();
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.on(signal, () => {
        service.stop();
        process.exit(0);
      });
    }
    break;
  }
  case 'install': {
    loadConfig(); // fail early without credentials
    const { plistPath, logPath } = launchd.install();
    say(m('cli.installed', { label: launchd.LABEL }));
    console.log(`  plist: ${plistPath}\n  log:   ${logPath}`);
    break;
  }
  case 'uninstall':
    say(launchd.uninstall() ? m('cli.uninstalled', { label: launchd.LABEL }) : m('cli.notInstalled'));
    break;
  case 'hooks': {
    if (arg === 'install') for (const line of integrations.install()) console.log(`✓ ${render(LOCALE, line)}`);
    else if (arg === 'uninstall') {
      const done = integrations.uninstall();
      console.log(done.length ? done.map((l) => `✓ ${render(LOCALE, l)}`).join('\n') : render(LOCALE, m('cli.nothingInstalled')));
    } else console.log(JSON.stringify(integrations.status(), null, 2));
    break;
  }
  case 'status': {
    let machine = 'not initialised';
    try {
      const config = loadConfig();
      machine = `${config.machineId} (${config.machineName})`;
    } catch {
      // keep default
    }
    console.log(JSON.stringify({ config: configPath, machine, launchAgent: launchd.status(), hooks: integrations.status() }, null, 2));
    break;
  }
  case 'doctor': {
    const report = await runDoctor({ mode: 'cli' });
    if (values.json) console.log(JSON.stringify(renderReport(LOCALE, report), null, 2));
    else console.log(formatReport(report, LOCALE));
    if (report.checks.some((c) => c.level === 'fail')) process.exitCode = 1;
    break;
  }
  case 'sessions': {
    const { sessions, errors } = await new SessionRegistry().list();
    if (values.json) {
      console.log(JSON.stringify({ sessions, errors }, null, 2));
    } else {
      for (const s of sessions) console.log(row(s));
      for (const e of errors) console.error(`! ${e.source}: ${e.message}`);
      console.error(`${sessions.length} sessions`);
    }
    break;
  }
  case 'read': {
    if (!arg) throw new Error('usage: read <sessionId>');
    const { events } = await new SessionRegistry().read(arg, Number(values.limit));
    if (values.json) {
      console.log(JSON.stringify(events, null, 2));
    } else {
      for (const e of events) {
        const label = e.tool ? `${e.kind}(${e.tool.name}${e.tool.state ? `:${e.tool.state}` : ''})${e.tool.summary ? ` ${e.tool.summary.slice(0, 80)}` : ''}` : e.kind;
        console.log(`#${e.seq} ${label}${e.text ? `: ${e.text.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`);
      }
    }
    break;
  }
  default:
    console.error('usage: agent-relay init|pair|devices|revoke|run|install|uninstall|hooks|status|doctor|sessions|read');
    process.exitCode = 2;
}
