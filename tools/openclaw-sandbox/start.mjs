import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

const directory = '/home/node/.openclaw';
mkdirSync(directory, { recursive: true, mode: 0o700 });
const config = `${directory}/openclaw.json`;
if (!existsSync(config)) {
  writeFileSync(config, JSON.stringify({
    gateway: {
      mode: 'local',
      bind: 'loopback',
      port: 18789,
      auth: { mode: 'token', token: randomBytes(32).toString('hex') },
    },
    agents: { defaults: { workspace: `${directory}/workspace` } },
  }), { mode: 0o600 });
}
const child = spawn('openclaw', ['gateway', 'run'], { stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => child.kill(signal));
}
child.on('error', () => process.exit(1));
child.on('exit', (code) => process.exit(code ?? 1));
