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
import { cliLocale } from './i18n';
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

switch (command) {
  case 'init': {
    const envFile = values['env-file'];
    if (!envFile) throw new Error('usage: init --env-file <path> [--relay-url wss://<relay domain>/api/ws]');
    const { path, config, created } = initConfig(envFile, values['relay-url']);
    console.log(`${created ? 'Created' : 'Updated'} ${path} (machineId ${config.machineId}, name ${config.machineName}, relay ${config.relayUrl})`);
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
      console.log('Scan with the Agent Relay app (valid 10 minutes, one phone). Or paste this code into the app:\n');
      console.log(link + '\n');
    }
    if (values.png) {
      await QRCode.toFile(values.png, link, { errorCorrectionLevel: 'L', margin: 2, width: 512 });
      console.error(`QR image: ${values.png}`);
    }
    if (!launchd.status().running) {
      console.error('Note: the daemon must be running to finish pairing (`agent-relay run` or `agent-relay install`).');
    }
    const store = new DeviceStore();
    const deadline = Date.now() + PAIRING_TTL_MS;
    while (Date.now() < deadline) {
      const device = store.get(offer.deviceId);
      if (device) {
        console.error(`Paired with "${device.name}" (${device.deviceId}).`);
        process.exit(0);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    console.error('Pairing code expired.');
    process.exit(1);
    break;
  }
  case 'devices': {
    const devices = new DeviceStore().all();
    if (values.json) console.log(JSON.stringify(devices, null, 2));
    else if (devices.length === 0) console.log('No paired phones.');
    else for (const d of devices) console.log(`${d.deviceId}  ${d.name}  paired ${new Date(d.pairedAt).toLocaleString()}`);
    break;
  }
  case 'revoke': {
    if (!arg) throw new Error('usage: revoke <deviceId>');
    const removed = await revokeDevice(new Upstash(loadConfig().upstash), new DeviceStore(), arg);
    console.log(removed ? `Revoked ${arg}` : `No such device: ${arg}`);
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
    console.log(`Installed and started ${launchd.LABEL}\n  plist: ${plistPath}\n  log:   ${logPath}`);
    break;
  }
  case 'uninstall':
    console.log(launchd.uninstall() ? `Stopped and removed ${launchd.LABEL}` : 'Not installed');
    break;
  case 'hooks': {
    if (arg === 'install') for (const line of integrations.install()) console.log(`✓ ${line}`);
    else if (arg === 'uninstall') {
      const done = integrations.uninstall();
      console.log(done.length ? done.map((l) => `✓ ${l}`).join('\n') : 'Nothing installed');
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
    if (values.json) console.log(JSON.stringify(renderReport(cliLocale(), report), null, 2));
    else console.log(formatReport(report, cliLocale()));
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
