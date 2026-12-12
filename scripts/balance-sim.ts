import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simulateFullRun } from '../src/engine/index.ts';
import type { ArchetypeId, BotPolicy } from '../src/engine/index.ts';

interface BucketStats {
  runs: number;
  wins: number;
  winRatePct: number;
  avgFloorReached: number;
  avgTurns: number;
  avgScore: number;
  avgRulesTriggered: number;
  maxChainObserved: number;
  avgWallSlams: number;
  avgRunesForged: number;
  floorDeaths: Record<number, number>;
  crashes: number;
  infiniteLoops: number;
  nanErrors: number;
}

function emptyBucket(): BucketStats {
  return {
    runs: 0,
    wins: 0,
    winRatePct: 0,
    avgFloorReached: 0,
    avgTurns: 0,
    avgScore: 0,
    avgRulesTriggered: 0,
    maxChainObserved: 0,
    avgWallSlams: 0,
    avgRunesForged: 0,
    floorDeaths: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
    crashes: 0,
    infiniteLoops: 0,
    nanErrors: 0,
  };
}

function finalize(b: BucketStats): BucketStats {
  const n = Math.max(1, b.runs);
  return {
    ...b,
    winRatePct: Number(((b.wins / n) * 100).toFixed(2)),
    avgFloorReached: Number((b.avgFloorReached / n).toFixed(2)),
    avgTurns: Number((b.avgTurns / n).toFixed(2)),
    avgScore: Number((b.avgScore / n).toFixed(1)),
    avgRulesTriggered: Number((b.avgRulesTriggered / n).toFixed(1)),
    avgWallSlams: Number((b.avgWallSlams / n).toFixed(2)),
    avgRunesForged: Number((b.avgRunesForged / n).toFixed(2)),
  };
}

const TOTAL_RUNS = 10000;
const PER_TACTICAL_ARCH = 2500;
const GREEDY_RUNS = 2500;
const ARCHETYPES: ArchetypeId[] = ['arc_forger', 'mirror_counter', 'kinetic_breaker'];

const t0 = Date.now();
const buckets: Record<string, BucketStats> = {
  arc_forger_tactical: emptyBucket(),
  mirror_counter_tactical: emptyBucket(),
  kinetic_breaker_tactical: emptyBucket(),
  mixed_greedy_baseline: emptyBucket(),
};
const overall = emptyBucket();

function record(bucket: BucketStats, arch: ArchetypeId, seed: string, policy: BotPolicy): void {
  const res = simulateFullRun(arch, seed, policy);
  for (const target of [bucket, overall]) {
    target.runs += 1;
    if (res.victory) {
      target.wins += 1;
    } else if (res.floorReached >= 1 && res.floorReached <= 6) {
      target.floorDeaths[res.floorReached] = (target.floorDeaths[res.floorReached] ?? 0) + 1;
    }
    target.avgFloorReached += res.floorReached;
    target.avgTurns += res.totalTurns;
    target.avgScore += res.score;
    target.avgRulesTriggered += res.rulesTriggered;
    if (res.maxChain > target.maxChainObserved) target.maxChainObserved = res.maxChain;
    target.avgWallSlams += res.wallSlams;
    target.avgRunesForged += res.runesForged;
    if (res.crashed) target.crashes += 1;
    if (res.infiniteLoopGuardHit) target.infiniteLoops += 1;
    target.nanErrors += res.nanOrInvariantErrors;
  }
}

for (const arch of ARCHETYPES) {
  const key = `${arch}_tactical`;
  for (let i = 0; i < PER_TACTICAL_ARCH; i++) {
    record(buckets[key], arch, `MC10K-${arch}-${i}`, 'tactical');
  }
}

for (let i = 0; i < GREEDY_RUNS; i++) {
  const arch = ARCHETYPES[i % ARCHETYPES.length];
  record(buckets.mixed_greedy_baseline, arch, `MC10K-greedy-${i}`, 'greedy');
}

const elapsedMs = Date.now() - t0;
const report = {
  generatedAt: new Date().toISOString(),
  totalRuns: TOTAL_RUNS,
  elapsedMs,
  runsPerSecond: Math.round((TOTAL_RUNS / Math.max(1, elapsedMs)) * 1000),
  zeroCrashVerified: overall.crashes === 0 && overall.infiniteLoops === 0 && overall.nanErrors === 0,
  overall: finalize(overall),
  cohorts: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, finalize(v)])),
};

const outPath = resolve(process.cwd(), 'balance-report.json');
writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8');
console.log(JSON.stringify(report, null, 2));
if (!report.zeroCrashVerified) {
  process.exitCode = 1;
}
