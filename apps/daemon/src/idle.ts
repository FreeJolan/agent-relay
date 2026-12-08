import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Seconds since the last keyboard / mouse / trackpad input on this Mac
 * (IOHIDSystem HIDIdleTime). Returns undefined if it cannot be read.
 */
export async function secondsSinceUserInput(): Promise<number | undefined> {
  try {
    const { stdout } = await execFileAsync('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4', '-k', 'HIDIdleTime'], {
      timeout: 5_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout);
    return match ? Number(match[1]) / 1e9 : undefined;
  } catch {
    return undefined;
  }
}
