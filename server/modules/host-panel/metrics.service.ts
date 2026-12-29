import { execFile } from 'node:child_process';
import { readFile, statfs } from 'node:fs/promises';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

async function cpu() {
  const values = (await readFile('/proc/stat', 'utf8')).split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
  return { total: values.reduce((a,b) => a+b, 0), idle: values[3] + values[4] };
}

async function gpu() {
  try {
    const { stdout } = await promisify(execFile)('/usr/bin/nvidia-smi', [
      '--query-gpu=name,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits',
    ], { timeout: 2000 });
    const [name, usage, temp] = stdout.trim().split('\n')[0].split(/,\s*/);
    return { name, usage: Number.isFinite(+usage) ? +usage : null, temperature: Number.isFinite(+temp) ? +temp : null };
  } catch { return null; }
}

async function sample() {
  const before = await cpu();
  const [after, memory, disk, graphics] = await Promise.all([
    delay(350).then(cpu), readFile('/proc/meminfo', 'utf8'), statfs('/'), gpu(),
  ]);
  const total = Number(memory.match(/^MemTotal:\s+(\d+)/m)?.[1]) * 1024;
  const available = Number(memory.match(/^MemAvailable:\s+(\d+)/m)?.[1]) * 1024;
  const busy = 1 - (after.idle - before.idle) / Math.max(1, after.total - before.total);
  return {
    host: hostname(), time: Date.now(), cpu: Math.round(100 * Math.max(0, Math.min(1, busy))),
    memory: { total, used: total - available,
      free: Number(memory.match(/^MemFree:\s+(\d+)/m)?.[1] ?? 0) * 1024,
      swap: Number(memory.match(/^SwapTotal:\s+(\d+)/m)?.[1] ?? 0) * 1024,
      swapFree: Number(memory.match(/^SwapFree:\s+(\d+)/m)?.[1] ?? 0) * 1024,
    },
    disk: { total: disk.blocks * disk.bsize, used: (disk.blocks - disk.bfree) * disk.bsize },
    gpu: graphics,
  };
}

let cached: ReturnType<typeof sample> | undefined;
let expires = 0;

/** Share one system sample across the host panel and providers' terminal resource center. */
export function readHostMetrics() {
  if (!cached || Date.now() >= expires) {
    expires = Date.now() + 3000;
    cached = sample();
  }
  return cached;
}
