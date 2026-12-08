import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Keeps the Mac from idle-sleeping while the daemon runs: `caffeinate -i -w <pid>`
 * exits by itself when the daemon does. The display may still sleep. A closed
 * lid still sleeps the Mac unless it is on power with an external display.
 */
export function holdAwake(log: (event: string, fields?: Record<string, unknown>) => void): () => void {
  let child: ChildProcess | undefined;
  let stopped = false;
  let restartTimer: NodeJS.Timeout | undefined;

  const start = () => {
    child = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
    log('caffeinate_started', { pid: child.pid });
    child.on('exit', (code, signal) => {
      if (stopped) return;
      log('caffeinate_exited', { code, signal });
      restartTimer = setTimeout(start, 5_000);
    });
  };
  start();

  return () => {
    stopped = true;
    if (restartTimer) clearTimeout(restartTimer);
    child?.kill();
  };
}
