import { CARDINAL_DIRS, coordKey, hasClearAxisLine, inBounds, isTileBlockingMovement } from './ai.ts';
import {
  createRun,
  getValidMoves,
  getValidStrikeTargets,
  pickReward,
  stepPlayerAction,
  validateStateInvariants,
} from './engine.ts';
import { SeededRNG } from './prng.ts';
import { GRID_SIZE } from './types.ts';
import type { ArchetypeId, Coord, GameState, PlayerAction } from './types.ts';

export type BotPolicy = 'tactical' | 'greedy';

function computeDangerMap(state: GameState): Map<string, number> {
  const danger = new Map<string, number>();
  for (const e of state.enemies) {
    if (e.hp <= 0 || e.intent.damage <= 0) continue;
    for (const t of e.intent.targetTiles) {
      const k = coordKey(t.x, t.y);
      danger.set(k, (danger.get(k) ?? 0) + e.intent.damage);
    }
  }
  return danger;
}

/**
 * Computes true BFS shortest walkable path distance from every board tile to the nearest living enemy.
 * Eliminates wall/void deadlock oscillation completely in O(64) time.
 */
function computeEnemyBfsGrid(state: GameState): number[][] {
  const dist: number[][] = Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill(99));
  const queue: Coord[] = [];

  for (const e of state.enemies) {
    if (e.hp > 0 && inBounds(e.x, e.y)) {
      dist[e.y][e.x] = 0;
      queue.push({ x: e.x, y: e.y });
    }
  }

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const nextD = dist[cur.y][cur.x] + 1;
    for (const d of CARDINAL_DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (!inBounds(nx, ny) || dist[ny][nx] <= nextD) continue;
      if (isTileBlockingMovement(state.grid[ny][nx])) continue;
      dist[ny][nx] = nextD;
      queue.push({ x: nx, y: ny });
    }
  }

  return dist;
}

function hasCounterReflectRule(state: GameState): boolean {
  return state.compiledRules.some(
    (r) =>
      r.enabled &&
      (r.trigger.id === 'ON_HIT' || r.trigger.id === 'ON_SHIELD_BLOCK') &&
      (r.verb.id === 'REVERSE_REFLECT' || r.verb.id === 'FIRE_BEAM' || r.verb.id === 'CHAIN_ZAP'),
  );
}

function canStrikeAnyFrom(state: GameState, pos: Coord): boolean {
  for (const e of state.enemies) {
    if (e.hp <= 0) continue;
    const d = Math.abs(e.x - pos.x) + Math.abs(e.y - pos.y);
    if (d > 2) continue;
    if (hasClearAxisLine(state.grid, pos, e)) return true;
    if (Math.abs(e.x - pos.x) === 1 && Math.abs(e.y - pos.y) === 1) return true;
  }
  return false;
}

function scoreBoardPosition(
  state: GameState,
  before: GameState,
  policy: BotPolicy,
  bfsGrid: number[][],
  visitedThisTurn: Set<string>,
): number {
  if (state.phase === 'victory') return 10000;
  if (state.phase === 'reward') return 5000 + state.player.hp * 20;
  if (state.phase === 'defeat') return -10000;

  const dangerMap = computeDangerMap(state);
  const incomingDmg = dangerMap.get(coordKey(state.player.x, state.player.y)) ?? 0;
  const counterMode = hasCounterReflectRule(state);

  const prevEnemyHp = before.enemies.reduce((s, e) => s + Math.max(0, e.hp), 0);
  const nextEnemyHp = state.enemies.reduce((s, e) => s + Math.max(0, e.hp), 0);
  const prevEnemyShield = before.enemies.reduce((s, e) => s + Math.max(0, e.shield), 0);
  const nextEnemyShield = state.enemies.reduce((s, e) => s + Math.max(0, e.shield), 0);
  const dmgDone = Math.max(0, prevEnemyHp - nextEnemyHp) + Math.max(0, prevEnemyShield - nextEnemyShield) * 0.8;
  const bossPhaseBreak = state.enemies.some((e, i) => e.isBoss && e.bossPhase > (before.enemies[i]?.bossPhase ?? 1))
    ? 38
    : 0;

  const prevLiving = before.enemies.filter((e) => e.hp > 0).length;
  const nextLiving = state.enemies.filter((e) => e.hp > 0).length;
  const kills = prevLiving - nextLiving;

  const hpDelta = state.player.hp - before.player.hp;
  const shieldDelta = state.player.shield - before.player.shield;
  const runeDelta = state.runes.length - before.runes.length;
  const shieldWeight = incomingDmg > 0 ? 4.2 : 0.35;

  let score =
    dmgDone * 10.5 +
    (dmgDone > 0 ? 6 : 0) +
    bossPhaseBreak +
    kills * 62 +
    hpDelta * 14 +
    shieldDelta * shieldWeight +
    runeDelta * 4.5;

  const prevDist = bfsGrid[before.player.y][before.player.x];
  const nextDist = bfsGrid[state.player.y][state.player.x];
  if (dmgDone === 0) {
    score += (prevDist - nextDist) * 7.5;
    if (state.player.ap > 0 && canStrikeAnyFrom(state, state.player)) {
      score += 12;
    }
  }

  if (
    (state.player.x !== before.player.x || state.player.y !== before.player.y) &&
    visitedThisTurn.has(coordKey(state.player.x, state.player.y))
  ) {
    score -= 26;
  }

  const unblockedDanger = Math.max(0, incomingDmg - state.player.shield);
  if (policy === 'tactical') {
    if (counterMode && incomingDmg > 0 && unblockedDanger <= 3 && state.player.hp > 12) {
      score += 24 - unblockedDanger * 5.5;
    } else {
      score -= unblockedDanger * 11 + Math.min(incomingDmg, state.player.shield) * 1.1;
    }
  } else {
    // Casual / greedy policy under-reacts to danger & focuses on raw aggression
    score -= unblockedDanger * 2.2;
  }

  if (state.grid[state.player.y][state.player.x] === 'magma') {
    score -= 14;
  }

  return score;
}

function selectCandidateMoves(
  state: GameState,
  moves: Coord[],
  bfsGrid: number[][],
  visitedThisTurn: Set<string>,
  limit = 7,
): Coord[] {
  if (moves.length <= limit) return moves;
  const dangerMap = computeDangerMap(state);
  const counterMode = hasCounterReflectRule(state);

  const scored = moves.map((m) => {
    const dmg = dangerMap.get(coordKey(m.x, m.y)) ?? 0;
    const dist = bfsGrid[m.y][m.x];
    const canHit = canStrikeAnyFrom(state, m);
    let s = -dist * 5.5 + (canHit ? 11 : 0);
    if (visitedThisTurn.has(coordKey(m.x, m.y))) s -= 20;
    if (counterMode && state.player.shield >= 4 && dmg > 0 && dmg <= state.player.shield + 3) {
      s += 12;
    } else {
      s -= dmg * 4.5;
    }
    if (state.grid[m.y][m.x] === 'magma') s -= 15;
    if (state.grid[m.y][m.x] === 'conduit') s += 2.5;
    return { m, s };
  });

  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, limit).map((x) => x.m);
}

export function chooseBotAction(
  state: GameState,
  policy: BotPolicy = 'tactical',
  visitedThisTurn: Set<string> = new Set(),
  rng?: SeededRNG,
): PlayerAction {
  if (state.phase !== 'battle' || state.player.ap <= 0) {
    return { type: 'END_TURN' };
  }

  const bfsGrid = computeEnemyBfsGrid(state);
  const actions: PlayerAction[] = [];
  for (const target of getValidStrikeTargets(state)) {
    actions.push({ type: 'STRIKE', targetId: target.id });
  }
  const moves = selectCandidateMoves(
    state,
    getValidMoves(state),
    bfsGrid,
    visitedThisTurn,
    policy === 'tactical' ? 7 : 4,
  );
  for (const m of moves) {
    actions.push({ type: 'MOVE', to: m });
  }
  if (!state.player.focusUsedThisTurn && (policy === 'tactical' || (rng && rng.next() < 0.25))) {
    actions.push({ type: 'FOCUS' });
  }

  const dangerMap = computeDangerMap(state);
  const currentDanger = dangerMap.get(coordKey(state.player.x, state.player.y)) ?? 0;
  const counterMode = hasCounterReflectRule(state);

  let bestAction: PlayerAction = { type: 'END_TURN' };
  let bestScore = -Math.max(0, currentDanger - state.player.shield) * (policy === 'tactical' ? 11 : 2.2) - 2;
  if (counterMode && currentDanger > 0 && currentDanger <= state.player.shield + 2 && state.player.hp > 12) {
    bestScore = 15;
  }

  for (const act of actions) {
    const { state: next } = stepPlayerAction(state, act, { recordUndo: false });
    if (next === state) continue;
    let s = scoreBoardPosition(next, state, policy, bfsGrid, visitedThisTurn);
    if (act.type === 'FOCUS' && currentDanger === 0) {
      s -= 14;
    }
    if (rng) {
      s += (rng.next() - 0.5) * (policy === 'greedy' ? 8.5 : 2.2);
    }
    if (s > bestScore) {
      bestScore = s;
      bestAction = act;
    }
  }

  return bestAction;
}

export function chooseBotReward(state: GameState, policy: BotPolicy, rng: SeededRNG): number {
  if (state.rewards.length === 0) return 0;
  if (policy === 'greedy') {
    return rng.int(0, state.rewards.length - 1);
  }
  if (state.player.hp < Math.floor(state.player.maxHp * 0.62)) {
    const repIdx = state.rewards.findIndex((r) => r.kind === 'repair' || (r.healAmount ?? 0) >= 6);
    if (repIdx >= 0) return repIdx;
  }
  const relIdx = state.rewards.findIndex((r) => r.kind === 'relic');
  if (relIdx >= 0) return relIdx;
  const upgIdx = state.rewards.findIndex((r) => r.kind === 'upgrade_slot');
  if (upgIdx >= 0) return upgIdx;
  return 0;
}

export interface SimulationRunResult {
  archetypeId: ArchetypeId;
  seed: string;
  policy: BotPolicy;
  victory: boolean;
  floorReached: number;
  totalTurns: number;
  score: number;
  rulesTriggered: number;
  maxChain: number;
  wallSlams: number;
  runesForged: number;
  enemiesDefeated: number;
  crashed: boolean;
  infiniteLoopGuardHit: boolean;
  nanOrInvariantErrors: number;
  errorMsg?: string;
}

export function simulateFullRun(
  archetypeId: ArchetypeId,
  seed: string,
  policy: BotPolicy = 'tactical',
  maxTotalSteps = 420,
): SimulationRunResult {
  const rng = new SeededRNG(`sim:${seed}`);
  let state: GameState;
  let nanOrInvariantErrors = 0;
  let infiniteLoopGuardHit = false;

  try {
    state = createRun(archetypeId, seed);
    let steps = 0;
    let visitedThisTurn = new Set<string>([coordKey(state.player.x, state.player.y)]);

    while (state.phase === 'battle' || state.phase === 'reward') {
      steps += 1;
      if (steps > maxTotalSteps) {
        infiniteLoopGuardHit = true;
        break;
      }

      if (state.phase === 'reward') {
        const pickIdx = chooseBotReward(state, policy, rng);
        state = pickReward(state, pickIdx);
        visitedThisTurn = new Set<string>([coordKey(state.player.x, state.player.y)]);
      } else {
        const action = chooseBotAction(state, policy, visitedThisTurn, rng);
        const res = stepPlayerAction(state, action, { recordUndo: false });
        state = res.state;
        if (action.type === 'END_TURN') {
          visitedThisTurn = new Set<string>([coordKey(state.player.x, state.player.y)]);
        } else {
          visitedThisTurn.add(coordKey(state.player.x, state.player.y));
        }
      }

      if (steps % 12 === 0 || state.phase === 'victory' || state.phase === 'defeat') {
        const issues = validateStateInvariants(state);
        if (issues.length > 0) {
          nanOrInvariantErrors += issues.length;
        }
      }
    }

    const finalIssues = validateStateInvariants(state);
    nanOrInvariantErrors += finalIssues.length;

    return {
      archetypeId,
      seed,
      policy,
      victory: state.phase === 'victory',
      floorReached: state.floor,
      totalTurns: state.stats.totalTurns,
      score: state.stats.score,
      rulesTriggered: state.stats.rulesTriggered,
      maxChain: state.stats.maxChainInAction,
      wallSlams: state.stats.wallSlams,
      runesForged: state.stats.runesForged,
      enemiesDefeated: state.stats.enemiesDefeated,
      crashed: false,
      infiniteLoopGuardHit,
      nanOrInvariantErrors,
    };
  } catch (err) {
    return {
      archetypeId,
      seed,
      policy,
      victory: false,
      floorReached: 0,
      totalTurns: 0,
      score: 0,
      rulesTriggered: 0,
      maxChain: 0,
      wallSlams: 0,
      runesForged: 0,
      enemiesDefeated: 0,
      crashed: true,
      infiniteLoopGuardHit: false,
      nanOrInvariantErrors: 1,
      errorMsg: err instanceof Error ? err.message : String(err),
    };
  }
}
