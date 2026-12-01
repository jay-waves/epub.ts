import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const queueLimit = 3 * 60_000;
const chains = {
  linux: ['package-linux'],
  macos: ['package-macos-arm64'],
  windows: ['package-windows', 'verify-windows'],
};

export function platformState(jobs, chain, now) {
  let eligible = Date.parse(jobs.get('web')?.completed_at);
  if (!Number.isFinite(eligible)) throw Error('Missing web build completion time');
  for (const name of chain) {
    const job = jobs.get(name);
    const deadline = eligible + queueLimit;
    if (!job || job.status === 'queued' || job.status === 'waiting' || job.status === 'pending') {
      return now >= deadline ? 'expired' : 'waiting';
    }
    // Queued jobs can already have started_at. Evaluate it only after dispatch.
    if (job.runner_id && Date.parse(job.started_at) > deadline) return 'expired';
    if (job.status !== 'completed') return 'waiting';
    if (job.conclusion !== 'success') throw Error(`${name}: ${job.conclusion}`);
    eligible = Date.parse(job.completed_at);
  }
  return 'ready';
}

if (import.meta.main) {
  const endpoint = `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/jobs?filter=latest&per_page=100`;
  const remaining = new Set(Object.keys(chains));
  const ready = [];
  while (remaining.size) {
    const { jobs } = JSON.parse(execFileSync('gh', ['api', endpoint], { encoding: 'utf8' }));
    const byName = new Map(jobs.map(job => [job.name, job]));
    for (const platform of remaining) {
      const state = platformState(byName, chains[platform], Date.now());
      if (state === 'waiting') continue;
      console.log(`${platform}: ${state}`);
      if (state === 'ready') ready.push(platform);
      remaining.delete(platform);
    }
    if (remaining.size) await delay(5000);
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `ready=${JSON.stringify(ready)}\n`);
}
