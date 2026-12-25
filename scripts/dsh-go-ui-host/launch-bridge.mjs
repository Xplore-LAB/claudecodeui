// Start a configured, loopback-only DSH Go host and retain its rotating login token.
import { spawn } from 'node:child_process';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';

const [runtime, patch, tokenFile, port] = process.argv.slice(2);
if (!runtime || !patch || !tokenFile || !/^\d{1,5}$/.test(port ?? '')) {
  throw new Error('Expected DSH runtime, bridge patch, token file and port.');
}
await mkdir(dirname(tokenFile), { recursive: true, mode: 0o700 });
await rm(tokenFile, { force: true });
const child = spawn(process.execPath, [runtime, 'web', '--patch', patch, '--host', '127.0.0.1', '--port', port, '--no-open'], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
for (const stream of [child.stdout, child.stderr]) {
  const lines = createInterface({ input: stream });
  lines.on('line', async line => {
    const ready = /^dsh web: (http:\/\/127\.0\.0\.1:\d+\/)\?token=([\w-]+)/.exec(line);
    if (ready) {
      if (new URL(ready[1]).port !== port) return child.kill('SIGTERM');
      try {
        await writeFile(tokenFile + '.next', ready[2] + '\n', { mode: 0o600 });
        await rename(tokenFile + '.next', tokenFile);
        console.log('DSH Go bridge ready on loopback port ' + port);
      } catch {
        console.error('Failed to save the private DSH Go bridge token.');
        child.kill('SIGTERM');
      }
    } else {
      console.log(line.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]'));
    }
  });
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
