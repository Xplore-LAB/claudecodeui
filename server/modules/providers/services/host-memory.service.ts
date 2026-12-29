import { execFile } from 'node:child_process';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { promisify } from 'node:util';

import { readHostMetrics } from '@/modules/host-panel/index.js';

const run = promisify(execFile);
const mib = 1024 ** 2;
let lastSample: { at: number; promise: ReturnType<typeof sample> } | undefined;

async function read(file: string) {
  return readFile(file, 'utf8').then(s => s.trim(), () => '');
}

async function cgroup(pid: number) {
  const location = (await read('/proc/' + pid + '/cgroup')).match(/^0::(\/[^\n]*)$/m)?.[1];
  if (!location || location === '/' || location.includes('..')) return null;
  return '/sys/fs/cgroup' + location;
}

// One tmux-spawn scope per pane on systemd. Never credit a shared parent
// (potentially the entire user slice) to an individual conversation.
async function scopeMemory(dir: string | null) {
  if (!dir || !/\/tmux-spawn-[\da-f-]+\.scope$/.test(dir)) return null;
  const raw = await read(dir + '/memory.current');
  return /^\d+$/.test(raw) ? Number(raw) / mib : null;
}

async function sample() {
  const { cpu, gpu, memory } = await readHostMetrics();
  const total = memory.total / mib;
  const available = (memory.total - memory.used) / mib;
  // Dedicated GPU memory is not part of the pie on hosts with separate VRAM.
  let sharedGpu = 0;
  if (gpu?.name.includes('GB10')) {
    const processes = await run('/usr/bin/nvidia-smi', ['--query-compute-apps=used_gpu_memory', '--format=csv,noheader,nounits'],
      { timeout: 1800 }).then(result => result.stdout, () => '');
    for (const value of processes.split('\n')) if (/^\d+$/.test(value.trim())) sharedGpu += Number(value);
  }
  return {
    total, available, free: memory.free / mib, swap: memory.swap / mib, swapUsed: (memory.swap - memory.swapFree) / mib,
    cpu, gpu: gpu?.usage ?? null, sharedGpu, low: available < Math.min(total * 0.08, 8192),
  };
}

/** The resource panel shares a short-lived hardware sample between connected clients. */
export async function hostMemory() {
  if (!lastSample || Date.now() - lastSample.at > 4000) lastSample = { at: Date.now(), promise: sample() };
  return lastSample.promise;
}

/** Resource panel only. Leave absent and multiply-owned scopes unmeasured. */
export async function terminalMemory(pids: number[]) {
  const dirs = await Promise.all(pids.map(pid => cgroup(pid)));
  return new Map(await Promise.all(pids.map(async (pid, i) => {
    const dir = dirs[i];
    const memory = dirs.indexOf(dir) === dirs.lastIndexOf(dir) ? await scopeMemory(dir) : null;
    return [pid, memory] as const;
  })));
}

/** The sleep guard must see this exact writer and no children besides the two known stateless MCPs. */
export async function hasOnlyIdleHelpers(pid: number, native: string) {
  const dir = await cgroup(pid);
  if (!dir || !/\/tmux-spawn-[\da-f-]+\.scope$/.test(dir)) return false;
  const pids = (await read(dir + '/cgroup.procs')).split(/\s+/).map(Number);
  if (!pids.includes(pid)) return false;
  const fd = '/proc/' + pid + '/fd';
  const links = await readdir(fd).catch(() => []);
  const locks = (await Promise.all(links.map(async file => {
    const link = await readlink(fd + '/' + file).catch(() => '');
    return link.includes('/thread-writer-locks/') && (await read('/proc/' + pid + '/fdinfo/' + file)).includes('FLOCK') ? link : '';
  }))).filter(Boolean);
  if (locks.length !== 1 || !locks[0].endsWith('/' + native + '.lock')) return false;
  for (const child of pids) {
    if (child === pid) continue;
    const args = (await read('/proc/' + child + '/cmdline')).split('\0').filter(Boolean);
    const parent = Number((await read('/proc/' + child + '/status')).match(/^PPid:\s+(\d+)/m)?.[1]);
    if (parent !== pid && !pids.includes(parent)) return false;
    const proxy = args[1] === '-ISu' && args[2]?.endsWith('/cloudcli-idle-mcp.py');
    const paper = args.length === 3 && args[1] === '-m' && args[2] === 'paper_search_mcp.server';
    const browser = args.length === 2 && args[1]?.endsWith('/browser-use-mcp.js');
    if (!proxy && !paper && !browser) return false;
  }
  return true;
}
