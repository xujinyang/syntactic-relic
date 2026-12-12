import {
  CARDINAL_DIRS,
  chooseEnemyMove,
  coordKey,
  hasClearAxisLine,
  inBounds,
  isTileBlockingMovement,
  isTileOccupied,
  manhattan,
  planEnemyIntent,
  traceBeamTiles,
} from './ai.ts';
import {
  ALL_TOKENS,
  ALL_TOKEN_LIST,
  ARCHETYPES,
  ENEMY_TEMPLATES,
  FLOOR_BLUEPRINTS,
  RELICS,
  RELIC_LIST,
  parseLayout,
} from './catalog.ts';
import { compileRules } from './compiler.ts';
import { SeededRNG } from './prng.ts';
import {
  BASE_MOVE_RANGE,
  BASE_PLAYER_AP,
  BASE_STRIKE_DAMAGE,
  BASE_STRIKE_RANGE,
  GRID_SIZE,
  MAX_CHAIN_DEPTH,
  MAX_EVENTS_PER_ACTION,
  TOTAL_FLOORS,
} from './types.ts';
import type {
  ActionPreview,
  AnyTokenId,
  ArchetypeId,
  CompiledRuleAST,
  Coord,
  Direction,
  EnemyState,
  EnemyType,
  GameEvent,
  GameSnapshot,
  GameState,
  ModifierId,
  PlayerAction,
  RelicId,
  RewardOption,
  RuleSlot,
  RuneEntity,
  RuneType,
  TileType,
  TokenKind,
  TriggerId,
  VerbId,
} from './types.ts';

interface ExecContext {
  events: GameEvent[];
  depth: number;
  chainCount: number;
  slotExecCounts: number[];
  recursionShieldGranted: boolean;
}

interface TriggerPayload {
  triggerId: TriggerId;
  origin: Coord;
  direction?: Direction;
  sourceEnemyId?: string;
  targetEnemyId?: string;
}

function safeNum(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function safeInt(v: number, min = 0): number {
  const n = Math.round(safeNum(v, min));
  return n < min ? min : n;
}

function hasRelic(state: GameState, relicId: RelicId): boolean {
  return state.relics.includes(relicId);
}

function pushEvent(ctx: ExecContext, ev: GameEvent): boolean {
  if (ctx.events.length >= MAX_EVENTS_PER_ACTION) return false;
  ctx.events.push(ev);
  return true;
}

function appendLog(state: GameState, msg: string): void {
  state.combatLog.push(msg);
  if (state.combatLog.length > 40) {
    state.combatLog.splice(0, state.combatLog.length - 40);
  }
}

export function cloneState(state: GameState): GameState {
  return {
    seed: state.seed,
    rngState: state.rngState,
    archetypeId: state.archetypeId,
    floor: state.floor,
    floorName: state.floorName,
    floorSubtitle: state.floorSubtitle,
    turn: state.turn,
    phase: state.phase,
    grid: state.grid.map((row) => [...row]),
    player: {
      ...state.player,
      facing: { ...state.player.facing },
    },
    enemies: state.enemies.map((e) => ({
      ...e,
      facing: { ...e.facing },
      intent: {
        ...e.intent,
        direction: e.intent.direction ? { ...e.intent.direction } : undefined,
        targetTiles: e.intent.targetTiles.map((c) => ({ ...c })),
      },
    })),
    runes: state.runes.map((r) => ({ ...r })),
    rules: state.rules.map((r) => ({ ...r })),
    compiledRules: state.compiledRules,
    inventory: [...state.inventory],
    relics: [...state.relics],
    rewards: state.rewards.map((rw) => ({ ...rw })),
    nextEntitySeq: state.nextEntitySeq,
    stats: {
      ...state.stats,
      triggerCounts: { ...state.stats.triggerCounts },
    },
    combatLog: [...state.combatLog],
    undoStack: state.undoStack, // immutable snapshots shared by reference until mutated
    actionEventsLast: [],
  };
}

function createSnapshot(state: GameState): GameSnapshot {
  return {
    player: { ...state.player, facing: { ...state.player.facing } },
    enemies: state.enemies.map((e) => ({
      ...e,
      facing: { ...e.facing },
      intent: {
        ...e.intent,
        direction: e.intent.direction ? { ...e.intent.direction } : undefined,
        targetTiles: e.intent.targetTiles.map((c) => ({ ...c })),
      },
    })),
    runes: state.runes.map((r) => ({ ...r })),
    rules: state.rules.map((r) => ({ ...r })),
    inventory: [...state.inventory],
    turn: state.turn,
    rngState: state.rngState,
    nextEntitySeq: state.nextEntitySeq,
    stats: {
      ...state.stats,
      triggerCounts: { ...state.stats.triggerCounts },
    },
    combatLog: [...state.combatLog],
  };
}

function spawnEnemy(
  state: GameState,
  type: EnemyType,
  pos: Coord,
  hpScale = 1,
): EnemyState {
  const tpl = ENEMY_TEMPLATES[type];
  state.nextEntitySeq += 1;
  const maxHp = Math.max(4, Math.round(tpl.maxHp * hpScale));
  const enemy: EnemyState = {
    id: `${type}_${state.floor}_${state.nextEntitySeq}`,
    type,
    name: tpl.name,
    x: pos.x,
    y: pos.y,
    hp: maxHp,
    maxHp,
    shield: tpl.isBoss ? 6 : tpl.type === 'sentinel' ? 3 : 0,
    armor: tpl.armor,
    moveRange: tpl.moveRange,
    baseDamage: tpl.baseDamage,
    isElite: tpl.isElite,
    isBoss: tpl.isBoss,
    bossPhase: 1,
    frozen: 0,
    burn: 0,
    vulnerable: 0,
    facing: { dx: -1, dy: 0 },
    intent: {
      type: 'melee',
      targetTiles: [],
      damage: tpl.baseDamage,
      knockback: 0,
      label: '待命',
    },
  };
  return enemy;
}

function ensureConnected(grid: TileType[][], start: Coord, targets: Coord[]): boolean {
  const visited = new Set<string>([coordKey(start.x, start.y)]);
  const queue: Coord[] = [start];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const d of CARDINAL_DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const k = coordKey(nx, ny);
      if (!inBounds(nx, ny) || visited.has(k)) continue;
      if (isTileBlockingMovement(grid[ny][nx])) continue;
      visited.add(k);
      queue.push({ x: nx, y: ny });
    }
  }
  return targets.every((t) => visited.has(coordKey(t.x, t.y)));
}

function setupFloor(state: GameState, floorNumber: number): void {
  const bp = FLOOR_BLUEPRINTS[Math.min(FLOOR_BLUEPRINTS.length - 1, Math.max(0, floorNumber - 1))];
  state.floor = bp.floor;
  state.floorName = bp.name;
  state.floorSubtitle = bp.subtitle;
  state.turn = 1;
  state.phase = 'battle';
  state.grid = parseLayout(bp.layout);
  state.runes = [];
  state.rewards = [];
  state.undoStack = [];

  const rng = new SeededRNG(state.rngState ^ (floorNumber * 2654435761));

  // Optional vertical mirror by seed so runs feel fresh while preserving symmetric tactical balance
  const flipY = rng.next() < 0.5;
  if (flipY) {
    state.grid.reverse();
  }

  const mapCoord = (c: Coord): Coord => ({ x: c.x, y: flipY ? GRID_SIZE - 1 - c.y : c.y });
  const pStart = mapCoord(bp.playerStart);
  // Slight player start jitter (+/-1 on Y if walkable floor)
  const pJitterY = pStart.y + rng.int(-1, 1);
  const actualPlayerStart: Coord =
    inBounds(pStart.x, pJitterY) && state.grid[pJitterY][pStart.x] === 'floor'
      ? { x: pStart.x, y: pJitterY }
      : pStart;

  state.player.x = actualPlayerStart.x;
  state.player.y = actualPlayerStart.y;
  state.player.prevX = actualPlayerStart.x;
  state.player.prevY = actualPlayerStart.y;
  state.player.facing = { dx: 1, dy: 0 };
  state.player.shield = hasRelic(state, 'OBSIDIAN_PLATING') ? 4 : 0;
  state.player.ap = state.player.maxAp + (hasRelic(state, 'KINETIC_BOOTS') ? 1 : 0);
  state.player.focusUsedThisTurn = false;
  state.player.apSurgeUsedThisTurn = false;
  state.player.astCacheUsedThisTurn = false;
  state.player.moveArcUsedThisTurn = false;

  // Build enemy spawns with seeded coordinate jitter & non-boss variant variety
  const usedKeys = new Set<string>([coordKey(actualPlayerStart.x, actualPlayerStart.y)]);
  const variantPool: EnemyType[] =
    floorNumber === 1
      ? ['stalker', 'prism']
      : floorNumber === 2
        ? ['stalker', 'prism', 'sentinel']
        : ['stalker', 'prism', 'sentinel', 'weaver'];

  const spawns: Array<{ type: EnemyType; pos: Coord; hpScale: number }> = [];
  for (let idx = 0; idx < bp.spawns.length; idx++) {
    const s = bp.spawns[idx];
    const basePos = mapCoord(s.pos);
    let chosenPos = basePos;
    const candidates: Coord[] = [basePos];
    for (const d of CARDINAL_DIRS) {
      const nx = basePos.x + d.dx;
      const ny = basePos.y + d.dy;
      if (inBounds(nx, ny) && !isTileBlockingMovement(state.grid[ny][nx]) && manhattan({ x: nx, y: ny }, actualPlayerStart) >= 3) {
        candidates.push({ x: nx, y: ny });
      }
    }
    const freeCandidates = candidates.filter((c) => !usedKeys.has(coordKey(c.x, c.y)));
    if (freeCandidates.length > 0) {
      chosenPos = rng.pick(freeCandidates);
    }
    usedKeys.add(coordKey(chosenPos.x, chosenPos.y));

    let chosenType = s.type;
    if (!ENEMY_TEMPLATES[s.type].isElite && !ENEMY_TEMPLATES[s.type].isBoss && idx === bp.spawns.length - 1 && rng.next() < 0.45) {
      chosenType = rng.pick(variantPool);
    }
    spawns.push({ type: chosenType, pos: chosenPos, hpScale: s.hpScale ?? 1 });
  }

  // Add 1-2 seeded bonus terrain accents (conduit / magma / wall) while guaranteeing full BFS connectivity
  const extraTiles: TileType[] = ['conduit', 'magma', 'wall'];
  const enemyCoords = spawns.map((s) => s.pos);
  for (let tries = 0; tries < 6; tries++) {
    const rx = rng.int(1, GRID_SIZE - 2);
    const ry = rng.int(1, GRID_SIZE - 2);
    if (usedKeys.has(coordKey(rx, ry)) || state.grid[ry][rx] !== 'floor') continue;
    const prevTile = state.grid[ry][rx];
    const nextTile = rng.pick(extraTiles);
    state.grid[ry][rx] = nextTile;
    if (!ensureConnected(state.grid, actualPlayerStart, enemyCoords)) {
      state.grid[ry][rx] = prevTile;
    } else if (tries >= 2) {
      break;
    }
  }

  state.enemies = spawns.map((s) => {
    const floorScale = ENEMY_TEMPLATES[s.type].isBoss ? 1 : 1 + (floorNumber - 1) * 0.16;
    return spawnEnemy(state, s.type, s.pos, s.hpScale * floorScale);
  });
  for (const e of state.enemies) {
    e.intent = planEnemyIntent(state, e);
  }
  state.rngState = rng.state;
  state.compiledRules = compileRules(state.rules);
  appendLog(state, `进入 ${bp.name} — 敌军 ${state.enemies.length} 单位已锁定`);
}

export function createRun(archetypeId: ArchetypeId, seed: string): GameState {
  const arch = ARCHETYPES[archetypeId];
  const rng = new SeededRNG(`${seed}:${archetypeId}`);
  const rules: RuleSlot[] = arch.startingRules.map((r) => ({ ...r }));

  const state: GameState = {
    seed,
    rngState: rng.state,
    archetypeId,
    floor: 1,
    floorName: '',
    floorSubtitle: '',
    turn: 1,
    phase: 'battle',
    grid: [],
    player: {
      x: 2,
      y: 5,
      prevX: 2,
      prevY: 5,
      facing: { dx: 1, dy: 0 },
      hp: arch.maxHp,
      maxHp: arch.maxHp,
      shield: 0,
      ap: BASE_PLAYER_AP,
      maxAp: BASE_PLAYER_AP,
      focusUsedThisTurn: false,
      apSurgeUsedThisTurn: false,
      astCacheUsedThisTurn: false,
      moveArcUsedThisTurn: false,
    },
    enemies: [],
    runes: [],
    rules,
    compiledRules: compileRules(rules),
    inventory: [...arch.startingInventory],
    relics: [...arch.startingRelics],
    rewards: [],
    nextEntitySeq: 0,
    stats: {
      totalTurns: 1,
      enemiesDefeated: 0,
      rulesTriggered: 0,
      maxChainInAction: 0,
      damageDealt: 0,
      damageBlocked: 0,
      wallSlams: 0,
      runesForged: 0,
      score: 0,
      triggerCounts: {},
    },
    combatLog: [],
    undoStack: [],
    actionEventsLast: [],
  };

  setupFloor(state, 1);
  return state;
}

export function getValidMoves(state: GameState): Coord[] {
  if (state.phase !== 'battle' || state.player.ap <= 0) return [];
  const visited = new Set<string>([coordKey(state.player.x, state.player.y)]);
  const moves: Coord[] = [];
  const queue: Array<{ x: number; y: number; dist: number }> = [
    { x: state.player.x, y: state.player.y, dist: 0 },
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.dist >= BASE_MOVE_RANGE) continue;
    for (const d of CARDINAL_DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const k = coordKey(nx, ny);
      if (!inBounds(nx, ny) || visited.has(k)) continue;
      if (isTileBlockingMovement(state.grid[ny][nx])) continue;
      if (isTileOccupied(state, nx, ny)) continue;
      visited.add(k);
      moves.push({ x: nx, y: ny });
      queue.push({ x: nx, y: ny, dist: cur.dist + 1 });
    }
  }
  return moves;
}

export function getValidStrikeTargets(state: GameState): EnemyState[] {
  if (state.phase !== 'battle' || state.player.ap <= 0) return [];
  const targets: EnemyState[] = [];
  for (const e of state.enemies) {
    if (e.hp <= 0) continue;
    const dist = manhattan(state.player, e);
    if (dist > BASE_STRIKE_RANGE) continue;
    // Allow cardinal range up to 3 with clear line of sight OR adjacent diagonal (Chebyshev 1)
    const los = hasClearAxisLine(state.grid, state.player, e);
    const isDiagAdjacent = Math.abs(e.x - state.player.x) === 1 && Math.abs(e.y - state.player.y) === 1;
    if (los || isDiagAdjacent) {
      targets.push(e);
    }
  }
  return targets;
}

function getLivingEnemies(state: GameState): EnemyState[] {
  return state.enemies.filter((e) => e.hp > 0);
}

function findNearestEnemy(state: GameState, from: Coord, excludeId?: string): EnemyState | null {
  let best: EnemyState | null = null;
  let bestDist = Infinity;
  for (const e of state.enemies) {
    if (e.hp <= 0 || e.id === excludeId) continue;
    const d = manhattan(from, e);
    if (d < bestDist) {
      bestDist = d;
      best = e;
    }
  }
  return best;
}

function getRuneAt(state: GameState, x: number, y: number): RuneEntity | undefined {
  return state.runes.find((r) => r.x === x && r.y === y);
}

function modifierToRuneType(modId: ModifierId): RuneType {
  if (modId === 'FROST_PULSE') return 'frost';
  if (modId === 'MAGMA_TRAP') return 'ember';
  if (modId === 'GRAVITY_COLLAPSE') return 'gravity';
  return 'arc';
}

function unitDir(from: Coord, to: Coord, fallback: Direction = { dx: 1, dy: 0 }): Direction {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return fallback;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return { dx: dx > 0 ? 1 : -1, dy: 0 };
  }
  return { dx: 0, dy: dy > 0 ? 1 : -1 };
}

function forgeRuneAt(
  state: GameState,
  pos: Coord,
  runeType: RuneType,
  basePower: number,
  ctx: ExecContext,
): RuneEntity | null {
  if (!inBounds(pos.x, pos.y)) return null;
  const tile = state.grid[pos.y][pos.x];
  if (tile === 'wall' || tile === 'void') return null;

  const power = safeInt(basePower + (hasRelic(state, 'RESONANCE_COIL') ? 2 : 0), 2);
  const ttl = 4 + (hasRelic(state, 'RESONANCE_COIL') ? 1 : 0);

  const existing = getRuneAt(state, pos.x, pos.y);
  if (existing) {
    existing.type = runeType;
    existing.power = Math.max(existing.power, power) + 1;
    existing.ttl = Math.max(existing.ttl, ttl);
    pushEvent(ctx, { type: 'RUNE_FORGE', rune: { ...existing } });
    return existing;
  }

  state.nextEntitySeq += 1;
  const rune: RuneEntity = {
    id: `rune_${state.nextEntitySeq}`,
    x: pos.x,
    y: pos.y,
    type: runeType,
    power,
    ttl,
  };
  state.runes.push(rune);
  state.stats.runesForged += 1;
  pushEvent(ctx, { type: 'RUNE_FORGE', rune: { ...rune } });
  return rune;
}

function dealDamageToEnemy(
  state: GameState,
  enemy: EnemyState,
  rawAmount: number,
  source: string,
  ctx: ExecContext,
  opts: { pierceArmor?: boolean; isCrit?: boolean } = {},
): number {
  if (enemy.hp <= 0) return 0;
  let dmg = safeNum(rawAmount, 0);
  if (enemy.vulnerable > 0) {
    dmg = Math.round(dmg * 1.5);
  }
  if (!opts.pierceArmor && enemy.armor > 0) {
    dmg = Math.max(1, dmg - enemy.armor);
  }
  const finalDmg = safeInt(dmg, 0);
  if (finalDmg <= 0) return 0;

  let blocked = 0;
  let hpLoss = finalDmg;
  if (enemy.shield > 0) {
    blocked = Math.min(enemy.shield, hpLoss);
    enemy.shield = safeInt(enemy.shield - blocked, 0);
    hpLoss = safeInt(hpLoss - blocked, 0);
  }

  enemy.hp = safeInt(enemy.hp - hpLoss, 0);
  state.stats.damageDealt += finalDmg;

  pushEvent(ctx, {
    type: 'DAMAGE',
    targetId: enemy.id,
    pos: { x: enemy.x, y: enemy.y },
    amount: finalDmg,
    blocked,
    source,
    isCrit: opts.isCrit,
  });

  // Boss Phase 2 transition check at <= 50% HP (fair telegraph: keep current turn intent, Phase 2 pattern starts next turn)
  if (enemy.isBoss && enemy.hp > 0 && enemy.bossPhase === 1 && enemy.hp <= Math.floor(enemy.maxHp * 0.5)) {
    enemy.bossPhase = 2;
    enemy.shield += 8;
    pushEvent(ctx, {
      type: 'BOSS_PHASE',
      enemyId: enemy.id,
      phase: 2,
      pos: { x: enemy.x, y: enemy.y },
      text: 'AXIOM-0 进入【语法过载】二阶段！',
    });
    appendLog(state, '⚠ BOSS AXIOM-0 进入二阶段：语法过载 (+8 护盾，下回合解锁双轴过载)');
  }

  if (enemy.hp <= 0) {
    state.stats.enemiesDefeated += 1;
    state.stats.score += enemy.isBoss ? 500 : enemy.isElite ? 220 : 80;
    pushEvent(ctx, {
      type: 'ENEMY_DEATH',
      enemyId: enemy.id,
      enemyType: enemy.type,
      pos: { x: enemy.x, y: enemy.y },
      name: enemy.name,
    });
    appendLog(state, `✦ 击毁 ${enemy.name}`);

    if (hasRelic(state, 'ENTROPY_SIPHON')) {
      healPlayer(state, 2, '熵能虹吸器', ctx);
      grantPlayerShield(state, 2, '熵能虹吸器', ctx);
    }

    dispatchTrigger(
      state,
      {
        triggerId: 'ON_KILL',
        origin: { x: enemy.x, y: enemy.y },
        direction: state.player.facing,
      },
      ctx,
    );
  }

  return finalDmg;
}

function healPlayer(state: GameState, amount: number, source: string, ctx: ExecContext): number {
  const heal = safeInt(amount, 0);
  if (heal <= 0 || state.player.hp <= 0) return 0;
  const before = state.player.hp;
  state.player.hp = Math.min(state.player.maxHp, state.player.hp + heal);
  const actual = state.player.hp - before;
  if (actual > 0) {
    pushEvent(ctx, {
      type: 'HEAL',
      targetId: 'player',
      pos: { x: state.player.x, y: state.player.y },
      amount: actual,
      source,
    });
  }
  return actual;
}

function grantPlayerShield(state: GameState, amount: number, source: string, ctx: ExecContext): number {
  const gain = safeInt(amount, 0);
  if (gain <= 0) return 0;
  state.player.shield = Math.min(40, state.player.shield + gain);
  pushEvent(ctx, {
    type: 'SHIELD',
    targetId: 'player',
    pos: { x: state.player.x, y: state.player.y },
    amount: gain,
    source,
  });
  return gain;
}

function damagePlayer(
  state: GameState,
  rawAmount: number,
  source: string,
  attacker: EnemyState | null,
  ctx: ExecContext,
): void {
  const dmg = safeInt(rawAmount, 0);
  if (dmg <= 0 || state.player.hp <= 0) return;

  if (attacker && hasRelic(state, 'MIRROR_PRISM')) {
    grantPlayerShield(state, 2, '逆熵镜面棱镜', ctx);
  }

  let blocked = 0;
  let hpLoss = dmg;
  if (state.player.shield > 0) {
    blocked = Math.min(state.player.shield, hpLoss);
    state.player.shield = safeInt(state.player.shield - blocked, 0);
    hpLoss = safeInt(hpLoss - blocked, 0);
    state.stats.damageBlocked += blocked;
  }

  state.player.hp = safeInt(state.player.hp - hpLoss, 0);
  pushEvent(ctx, {
    type: 'DAMAGE',
    targetId: 'player',
    pos: { x: state.player.x, y: state.player.y },
    amount: dmg,
    blocked,
    source,
  });

  const revDir = attacker
    ? unitDir(state.player, attacker, state.player.facing)
    : { dx: -state.player.facing.dx, dy: -state.player.facing.dy };

  if (blocked > 0 && state.player.hp > 0) {
    dispatchTrigger(
      state,
      {
        triggerId: 'ON_SHIELD_BLOCK',
        origin: { x: state.player.x, y: state.player.y },
        direction: revDir,
        sourceEnemyId: attacker?.id,
        targetEnemyId: attacker?.id,
      },
      ctx,
    );
  }

  if (state.player.hp > 0) {
    dispatchTrigger(
      state,
      {
        triggerId: 'ON_HIT',
        origin: { x: state.player.x, y: state.player.y },
        direction: revDir,
        sourceEnemyId: attacker?.id,
        targetEnemyId: attacker?.id,
      },
      ctx,
    );
  }

  if (state.player.hp > 0 && state.player.hp <= Math.floor(state.player.maxHp * 0.5)) {
    dispatchTrigger(
      state,
      {
        triggerId: 'ON_LOW_HP',
        origin: { x: state.player.x, y: state.player.y },
        direction: revDir,
        sourceEnemyId: attacker?.id,
      },
      ctx,
    );
  }
}

function shiftEnemyIntent(state: GameState, enemy: EnemyState, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  if (enemy.intent.type === 'beam' && enemy.intent.direction && !enemy.isBoss) {
    enemy.intent.targetTiles = traceBeamTiles(state.grid, { x: enemy.x, y: enemy.y }, enemy.intent.direction, GRID_SIZE);
    return;
  }
  if (enemy.intent.type === 'melee') {
    enemy.intent.targetTiles = enemy.intent.targetTiles
      .map((t) => ({ x: t.x + dx, y: t.y + dy }))
      .filter((t) => inBounds(t.x, t.y) && state.grid[t.y][t.x] !== 'wall');
  }
}

function applyKnockbackToEnemy(
  state: GameState,
  enemy: EnemyState,
  dir: Direction,
  distance: number,
  ctx: ExecContext,
): void {
  if (enemy.hp <= 0 || distance <= 0) return;
  if (dir.dx === 0 && dir.dy === 0) return;

  const startPos: Coord = { x: enemy.x, y: enemy.y };
  let slammedWall = false;
  let hitVoid = false;

  for (let step = 0; step < distance; step++) {
    if (enemy.hp <= 0) break;
    const nx = enemy.x + dir.dx;
    const ny = enemy.y + dir.dy;

    // Out of bounds or solid wall => Wall Slam!
    if (!inBounds(nx, ny) || state.grid[ny][nx] === 'wall') {
      slammedWall = true;
      state.stats.wallSlams += 1;
      const slamDmg = 3 + (hasRelic(state, 'VOID_ANCHOR') ? 2 : 0);
      pushEvent(ctx, { type: 'WALL_SLAM', targetId: enemy.id, pos: { x: enemy.x, y: enemy.y }, damage: slamDmg });
      dealDamageToEnemy(state, enemy, slamDmg, '撞墙碎裂', ctx, { pierceArmor: true, isCrit: true });
      dispatchTrigger(
        state,
        {
          triggerId: 'ON_WALL_SLAM',
          origin: { x: enemy.x, y: enemy.y },
          direction: dir,
          targetEnemyId: enemy.id,
        },
        ctx,
      );
      break;
    }

    // Void pit => Instant kill for regular/elite, heavy crush for Boss
    if (state.grid[ny][nx] === 'void') {
      hitVoid = true;
      state.stats.wallSlams += 1;
      if (enemy.isBoss) {
        const crushDmg = 8 + (hasRelic(state, 'VOID_ANCHOR') ? 3 : 0);
        pushEvent(ctx, { type: 'VOID_FALL', targetId: enemy.id, pos: { x: nx, y: ny }, damage: crushDmg, instantKill: false });
        dealDamageToEnemy(state, enemy, crushDmg, '深渊边缘反噬', ctx, { pierceArmor: true, isCrit: true });
      } else {
        const fatal = enemy.hp + enemy.shield + 10;
        enemy.x = nx;
        enemy.y = ny;
        pushEvent(ctx, { type: 'VOID_FALL', targetId: enemy.id, pos: { x: nx, y: ny }, damage: fatal, instantKill: true });
        dealDamageToEnemy(state, enemy, fatal, '坠入虚空深渊', ctx, { pierceArmor: true, isCrit: true });
      }
      dispatchTrigger(
        state,
        {
          triggerId: 'ON_WALL_SLAM',
          origin: { x: nx, y: ny },
          direction: dir,
          targetEnemyId: enemy.id,
        },
        ctx,
      );
      break;
    }

    // Occupied by player or another enemy => Collision slam!
    const blockingEnemy = state.enemies.find((e) => e.hp > 0 && e.id !== enemy.id && e.x === nx && e.y === ny);
    const blockedByPlayer = state.player.x === nx && state.player.y === ny;
    if (blockingEnemy || blockedByPlayer) {
      slammedWall = true;
      state.stats.wallSlams += 1;
      const colDmg = 3 + (hasRelic(state, 'VOID_ANCHOR') ? 2 : 0);
      pushEvent(ctx, { type: 'WALL_SLAM', targetId: enemy.id, pos: { x: enemy.x, y: enemy.y }, damage: colDmg });
      dealDamageToEnemy(state, enemy, colDmg, '撞击碰撞', ctx, { pierceArmor: true });
      if (blockingEnemy) {
        dealDamageToEnemy(state, blockingEnemy, colDmg, '连锁碰撞', ctx, { pierceArmor: true });
      }
      dispatchTrigger(
        state,
        {
          triggerId: 'ON_WALL_SLAM',
          origin: { x: enemy.x, y: enemy.y },
          direction: dir,
          targetEnemyId: enemy.id,
        },
        ctx,
      );
      break;
    }

    // Move 1 tile
    enemy.x = nx;
    enemy.y = ny;

    // Magma tile burn
    if (state.grid[ny][nx] === 'magma') {
      enemy.burn = Math.min(5, enemy.burn + 2);
      dealDamageToEnemy(state, enemy, 3, '熔岩灼烧', ctx, { pierceArmor: true });
    }

    // Rune step check
    const rune = getRuneAt(state, nx, ny);
    if (rune && enemy.hp > 0) {
      triggerRuneStep(state, enemy, rune, ctx);
    }
  }

  if (enemy.x !== startPos.x || enemy.y !== startPos.y || slammedWall || hitVoid) {
    if (enemy.hp > 0) {
      shiftEnemyIntent(state, enemy, enemy.x - startPos.x, enemy.y - startPos.y);
    }
    pushEvent(ctx, {
      type: 'KNOCKBACK',
      targetId: enemy.id,
      from: startPos,
      to: { x: enemy.x, y: enemy.y },
      slammedWall,
      hitVoid,
    });
  }
}

function triggerRuneStep(state: GameState, enemy: EnemyState, rune: RuneEntity, ctx: ExecContext): void {
  if (enemy.hp <= 0) return;
  dealDamageToEnemy(state, enemy, rune.power, '符文电涌', ctx, { pierceArmor: rune.type === 'arc' });
  if (rune.type === 'frost' && enemy.hp > 0) {
    enemy.frozen = Math.max(enemy.frozen, 1);
    pushEvent(ctx, { type: 'STATUS_APPLY', targetId: enemy.id, pos: { x: enemy.x, y: enemy.y }, status: 'frozen', value: 1 });
  } else if (rune.type === 'ember' && enemy.hp > 0) {
    enemy.burn = Math.min(5, enemy.burn + 2);
    pushEvent(ctx, { type: 'STATUS_APPLY', targetId: enemy.id, pos: { x: enemy.x, y: enemy.y }, status: 'burn', value: 2 });
  }
  dispatchTrigger(
    state,
    {
      triggerId: 'ON_RUNE_STEP',
      origin: { x: rune.x, y: rune.y },
      targetEnemyId: enemy.id,
    },
    ctx,
  );
}

function detonateRune(state: GameState, rune: RuneEntity, bonusPower: number, ctx: ExecContext): void {
  const idx = state.runes.findIndex((r) => r.id === rune.id);
  if (idx === -1) return;
  state.runes.splice(idx, 1);

  const dmg = safeInt(rune.power + bonusPower, 2);
  const blastTiles: Coord[] = [{ x: rune.x, y: rune.y }];
  for (const d of CARDINAL_DIRS) {
    const nx = rune.x + d.dx;
    const ny = rune.y + d.dy;
    if (inBounds(nx, ny) && state.grid[ny][nx] !== 'wall') {
      blastTiles.push({ x: nx, y: ny });
    }
  }
  pushEvent(ctx, { type: 'RUNE_DETONATE', pos: { x: rune.x, y: rune.y }, runeType: rune.type, damage: dmg });
  pushEvent(ctx, { type: 'SHOCKWAVE', center: { x: rune.x, y: rune.y }, tiles: blastTiles, color: '#22d3ee' });

  for (const t of blastTiles) {
    const e = state.enemies.find((en) => en.hp > 0 && en.x === t.x && en.y === t.y);
    if (e) {
      dealDamageToEnemy(state, e, dmg, '符文引爆', ctx, { pierceArmor: rune.type === 'arc' });
      if (rune.type === 'frost' && e.hp > 0) e.frozen = Math.max(e.frozen, 1);
      if (rune.type === 'ember' && e.hp > 0) e.burn = Math.min(5, e.burn + 2);
    }
  }

  dispatchTrigger(
    state,
    {
      triggerId: 'ON_RUNE_DETONATE',
      origin: { x: rune.x, y: rune.y },
    },
    ctx,
  );
}

function fireArcChain(
  state: GameState,
  origin: Coord,
  baseDamage: number,
  maxJumps: number,
  ctx: ExecContext,
  initialExcludeId?: string,
): EnemyState[] {
  const bonusRange = hasRelic(state, 'ARC_CAPACITOR') ? 1 : 0;
  const totalJumps = maxJumps + (hasRelic(state, 'ARC_CAPACITOR') ? 1 : 0);
  const hitIds = new Set<string>();
  if (initialExcludeId) hitIds.add(initialExcludeId);
  const hitEnemies: EnemyState[] = [];
  const points: Coord[] = [{ x: origin.x, y: origin.y }];
  let cursor = origin;

  // Check conduit amplification near origin
  let jumpRange = 2 + bonusRange;
  if (inBounds(origin.x, origin.y) && state.grid[origin.y][origin.x] === 'conduit') {
    jumpRange += 2;
  }

  for (let i = 0; i < totalJumps; i++) {
    let best: EnemyState | null = null;
    let bestDist = Infinity;
    for (const e of state.enemies) {
      if (e.hp <= 0 || hitIds.has(e.id)) continue;
      const d = manhattan(cursor, e);
      if (d <= jumpRange && d < bestDist) {
        bestDist = d;
        best = e;
      }
    }
    if (!best) break;
    hitIds.add(best.id);
    hitEnemies.push(best);
    points.push({ x: best.x, y: best.y });
    dealDamageToEnemy(state, best, Math.max(2, Math.round(baseDamage * (i === 0 ? 1 : 0.85))), '连锁电弧', ctx, {
      pierceArmor: true,
    });
    cursor = { x: best.x, y: best.y };
  }

  if (points.length > 1) {
    pushEvent(ctx, { type: 'ARC_LIGHTNING', points, color: '#22d3ee' });
  }
  return hitEnemies;
}

function applyModifierExtras(
  state: GameState,
  modId: ModifierId,
  center: Coord,
  hitEnemies: EnemyState[],
  baseDamage: number,
  dir: Direction,
  ctx: ExecContext,
): void {
  switch (modId) {
    case 'ARC_RUNE': {
      // Allow immediate free arc zap on movement once per turn (non-move triggers always arc freely!)
      const isMoveRule = center.x === state.player.prevX && center.y === state.player.prevY;
      if (isMoveRule && state.player.moveArcUsedThisTurn) {
        break;
      }
      if (isMoveRule) state.player.moveArcUsedThisTurn = true;
      const startFrom = hitEnemies[0] ? { x: hitEnemies[0].x, y: hitEnemies[0].y } : center;
      fireArcChain(state, startFrom, Math.max(2, Math.round(baseDamage * 0.65)), 2, ctx, hitEnemies[0]?.id);
      break;
    }
    case 'CROSS_NOVA': {
      const tiles: Coord[] = [];
      for (const d of CARDINAL_DIRS) {
        const nx = center.x + d.dx;
        const ny = center.y + d.dy;
        if (!inBounds(nx, ny) || state.grid[ny][nx] === 'wall') continue;
        tiles.push({ x: nx, y: ny });
        const e = state.enemies.find((en) => en.hp > 0 && en.x === nx && en.y === ny);
        if (e) {
          dealDamageToEnemy(state, e, Math.max(1, Math.round(baseDamage * 0.5)), '十字裂隙冲击', ctx);
          applyKnockbackToEnemy(state, e, d, 1, ctx);
        }
      }
      if (tiles.length > 0) {
        pushEvent(ctx, { type: 'SHOCKWAVE', center, tiles: [center, ...tiles], color: '#fb923c' });
      }
      break;
    }
    case 'FROST_PULSE': {
      const targets = hitEnemies.length > 0 ? hitEnemies : getLivingEnemies(state).filter((e) => manhattan(center, e) <= 2);
      for (const e of targets) {
        if (e.hp <= 0) continue;
        e.frozen = Math.max(e.frozen, 1);
        pushEvent(ctx, { type: 'STATUS_APPLY', targetId: e.id, pos: { x: e.x, y: e.y }, status: 'frozen', value: 1 });
      }
      break;
    }
    case 'MAGMA_TRAP': {
      forgeRuneAt(state, center, 'ember', Math.max(3, Math.round(baseDamage * 0.7)), ctx);
      for (const e of hitEnemies) {
        if (e.hp <= 0) continue;
        e.burn = Math.min(6, e.burn + 2);
        pushEvent(ctx, { type: 'STATUS_APPLY', targetId: e.id, pos: { x: e.x, y: e.y }, status: 'burn', value: 2 });
      }
      break;
    }
    case 'GRAVITY_COLLAPSE': {
      let pulled = 0;
      for (const e of getLivingEnemies(state)) {
        const dist = manhattan(center, e);
        if (dist >= 2 && dist <= 3) {
          const pullDir = unitDir(e, center);
          const nx = e.x + pullDir.dx;
          const ny = e.y + pullDir.dy;
          if (inBounds(nx, ny) && !isTileBlockingMovement(state.grid[ny][nx]) && !isTileOccupied(state, nx, ny, e.id)) {
            const from = { x: e.x, y: e.y };
            e.x = nx;
            e.y = ny;
            pulled += 1;
            shiftEnemyIntent(state, e, nx - from.x, ny - from.y);
            pushEvent(ctx, { type: 'KNOCKBACK', targetId: e.id, from, to: { x: nx, y: ny }, slammedWall: false, hitVoid: false });
            dealDamageToEnemy(state, e, 2, '重力坍缩挤压', ctx, { pierceArmor: true });
            const rune = getRuneAt(state, nx, ny);
            if (rune && e.hp > 0) triggerRuneStep(state, e, rune, ctx);
          }
        }
      }
      if (pulled > 0 && hitEnemies[0] && hitEnemies[0].hp > 0) {
        dealDamageToEnemy(state, hitEnemies[0], pulled * 2, '重力坍缩共鸣', ctx, { pierceArmor: true });
      }
      break;
    }
    case 'SHIELD_MATRIX': {
      grantPlayerShield(state, 3, '充能护盾矩阵', ctx);
      break;
    }
    case 'KINETIC_HAMMER': {
      for (const e of hitEnemies) {
        if (e.hp > 0) {
          applyKnockbackToEnemy(state, e, dir, 1, ctx);
        }
      }
      break;
    }
    case 'VAMPIRIC_RAY': {
      if (hitEnemies.length > 0) {
        healPlayer(state, 2, '嗜血修复射线', ctx);
      }
      break;
    }
    case 'PRISM_SPLIT': {
      const hitSet = new Set(hitEnemies.map((e) => e.id));
      const extra = getLivingEnemies(state).find((e) => !hitSet.has(e.id));
      if (extra) {
        pushEvent(ctx, {
          type: 'ARC_LIGHTNING',
          points: [center, { x: extra.x, y: extra.y }],
          color: '#e879f9',
        });
        dealDamageToEnemy(state, extra, Math.max(2, Math.round(baseDamage * 0.75)), '棱镜折射', ctx, {
          pierceArmor: true,
        });
      }
      break;
    }
    case 'AP_SURGE': {
      if (!state.player.apSurgeUsedThisTurn) {
        state.player.apSurgeUsedThisTurn = true;
        state.player.ap = Math.min(6, state.player.ap + 1);
        appendLog(state, '⚡ 算力超频：+1 AP');
      }
      break;
    }
    case 'CORROSIVE_MARK': {
      const targets = hitEnemies.length > 0 ? hitEnemies : getLivingEnemies(state).filter((e) => manhattan(center, e) <= 2);
      for (const e of targets) {
        if (e.hp <= 0) continue;
        e.vulnerable = Math.max(e.vulnerable, 2);
        pushEvent(ctx, { type: 'STATUS_APPLY', targetId: e.id, pos: { x: e.x, y: e.y }, status: 'vulnerable', value: 2 });
      }
      break;
    }
    default:
      break;
  }
}

function executeCompiledRule(
  state: GameState,
  ast: CompiledRuleAST,
  payload: TriggerPayload,
  ctx: ExecContext,
  powerScale = 1.0,
): void {
  // Resolve meta-macro COPY_LEFT_RULE safely without loops
  let verbId: VerbId = ast.verb.id as VerbId;
  if (verbId === 'COPY_LEFT_RULE') {
    const prev = ast.slotIndex > 0 ? state.compiledRules[ast.slotIndex - 1] : null;
    if (prev && prev.verb.id !== 'COPY_LEFT_RULE') {
      verbId = prev.verb.id as VerbId;
    } else {
      verbId = 'FIRE_BEAM';
    }
  }

  const modId = ast.modifier.id as ModifierId;
  const isPierce = modId === 'DOUBLE_PIERCE_BEAM';
  const pierceMult = isPierce ? 1.55 : 1.0;
  const flatBonus =
    (modId === 'OVERLOAD_PLASMA' ? 4 : 0) +
    (hasRelic(state, 'AST_CACHE') && !state.player.astCacheUsedThisTurn ? 2 : 0) +
    ((verbId === 'FIRE_BEAM' || verbId === 'REVERSE_REFLECT' || isPierce) && hasRelic(state, 'PRISM_LENS') ? 3 : 0);

  if (hasRelic(state, 'AST_CACHE') && !state.player.astCacheUsedThisTurn) {
    state.player.astCacheUsedThisTurn = true;
  }

  const baseDmg = safeInt(
    (ast.verb.power + ast.modifier.power * 0.65) * ast.synergyMultiplier * pierceMult * powerScale + flatBonus,
    1,
  );

  const primaryEnemy =
    (payload.targetEnemyId && state.enemies.find((e) => e.hp > 0 && e.id === payload.targetEnemyId)) ||
    (payload.sourceEnemyId && state.enemies.find((e) => e.hp > 0 && e.id === payload.sourceEnemyId)) ||
    findNearestEnemy(state, payload.origin);

  const dir = payload.direction ?? (primaryEnemy ? unitDir(state.player, primaryEnemy, state.player.facing) : state.player.facing);
  const hitEnemies: EnemyState[] = [];
  let effectCenter: Coord = payload.origin;

  switch (verbId) {
    case 'FORGE_BEHIND': {
      const forgePos: Coord =
        payload.origin.x !== state.player.x || payload.origin.y !== state.player.y
          ? payload.origin
          : { x: state.player.prevX, y: state.player.prevY };
      const runeType = modifierToRuneType(modId);
      const forged = forgeRuneAt(state, forgePos, runeType, Math.max(3, Math.round(baseDmg * 0.75)), ctx);
      effectCenter = forged ? { x: forged.x, y: forged.y } : forgePos;
      // If modifier is NOT ARC_RUNE, release a single close-range spark; if ARC_RUNE, let modifier drive the main arc chain
      if (modId !== 'ARC_RUNE') {
        const sparked = fireArcChain(state, effectCenter, Math.max(2, Math.round(baseDmg * 0.45)), 1, ctx);
        hitEnemies.push(...sparked);
      }
      break;
    }

    case 'REVERSE_REFLECT': {
      const target = primaryEnemy;
      const aimDir = target ? unitDir(state.player, target, dir) : dir;
      const beamTiles = traceBeamTiles(state.grid, state.player, aimDir, GRID_SIZE);
      const beamColor = isPierce ? '#f59e0b' : '#38bdf8';
      const endTile = beamTiles.length > 0 ? beamTiles[beamTiles.length - 1] : state.player;
      pushEvent(ctx, {
        type: 'BEAM',
        from: { x: state.player.x, y: state.player.y },
        to: endTile,
        tiles: beamTiles,
        color: beamColor,
        reflected: true,
      });

      const beamHitIds = new Set<string>();
      for (const t of beamTiles) {
        const e = state.enemies.find((en) => en.hp > 0 && en.x === t.x && en.y === t.y);
        if (e) {
          beamHitIds.add(e.id);
          hitEnemies.push(e);
          dealDamageToEnemy(state, e, baseDmg, '逆向反弹射束', ctx, { pierceArmor: true, isCrit: isPierce });
        }
      }
      // Guarantee reflected hit on diagonal attacker if beam axis missed them
      if (target && target.hp > 0 && !beamHitIds.has(target.id)) {
        pushEvent(ctx, {
          type: 'BEAM',
          from: { x: state.player.x, y: state.player.y },
          to: { x: target.x, y: target.y },
          tiles: [{ x: target.x, y: target.y }],
          color: beamColor,
          reflected: true,
        });
        hitEnemies.push(target);
        dealDamageToEnemy(state, target, baseDmg, '逆向反弹射束', ctx, { pierceArmor: true, isCrit: isPierce });
      }
      effectCenter = target ? { x: target.x, y: target.y } : endTile;
      break;
    }

    case 'FIRE_BEAM': {
      const aimDir = primaryEnemy ? unitDir(state.player, primaryEnemy, dir) : dir;
      const beamTiles = traceBeamTiles(state.grid, state.player, aimDir, GRID_SIZE);
      const endTile = beamTiles.length > 0 ? beamTiles[beamTiles.length - 1] : state.player;
      pushEvent(ctx, {
        type: 'BEAM',
        from: { x: state.player.x, y: state.player.y },
        to: endTile,
        tiles: beamTiles,
        color: isPierce ? '#f59e0b' : '#22d3ee',
      });
      const beamHitIds = new Set<string>();
      for (const t of beamTiles) {
        const e = state.enemies.find((en) => en.hp > 0 && en.x === t.x && en.y === t.y);
        if (e) {
          beamHitIds.add(e.id);
          hitEnemies.push(e);
          dealDamageToEnemy(state, e, baseDmg, '穿透语法射束', ctx, { pierceArmor: true, isCrit: isPierce });
        }
      }
      if (primaryEnemy && primaryEnemy.hp > 0 && !beamHitIds.has(primaryEnemy.id) && manhattan(state.player, primaryEnemy) <= 3) {
        pushEvent(ctx, {
          type: 'BEAM',
          from: { x: state.player.x, y: state.player.y },
          to: { x: primaryEnemy.x, y: primaryEnemy.y },
          tiles: [{ x: primaryEnemy.x, y: primaryEnemy.y }],
          color: isPierce ? '#f59e0b' : '#22d3ee',
        });
        hitEnemies.push(primaryEnemy);
        dealDamageToEnemy(state, primaryEnemy, baseDmg, '穿透语法射束', ctx, { pierceArmor: true, isCrit: isPierce });
      }
      effectCenter = hitEnemies[0] ? { x: hitEnemies[0].x, y: hitEnemies[0].y } : endTile;
      break;
    }

    case 'KNOCKBACK_WAVE': {
      const targets = primaryEnemy
        ? [primaryEnemy]
        : getLivingEnemies(state).filter((e) => manhattan(state.player, e) <= 2);
      for (const e of targets) {
        if (e.hp <= 0) continue;
        const pushDir = unitDir(state.player, e, dir);
        hitEnemies.push(e);
        dealDamageToEnemy(state, e, Math.max(1, Math.round(baseDmg * 0.55)), '强力击退波', ctx, { pierceArmor: isPierce });
        if (e.hp > 0) {
          applyKnockbackToEnemy(state, e, pushDir, 2, ctx);
        }
        effectCenter = { x: e.x, y: e.y };
      }
      break;
    }

    case 'DETONATE_RUNES': {
      if (state.runes.length > 0) {
        // Detonate up to 2 runes nearest to origin
        const sorted = [...state.runes].sort((a, b) => manhattan(a, payload.origin) - manhattan(b, payload.origin));
        const toBoom = sorted.slice(0, 2);
        for (const r of toBoom) {
          detonateRune(state, r, Math.round(baseDmg * 0.5), ctx);
          effectCenter = { x: r.x, y: r.y };
        }
      } else {
        // Fallback: instant syntax shockwave at origin!
        const blast: Coord[] = [payload.origin];
        for (const d of CARDINAL_DIRS) {
          const nx = payload.origin.x + d.dx;
          const ny = payload.origin.y + d.dy;
          if (inBounds(nx, ny) && state.grid[ny][nx] !== 'wall') blast.push({ x: nx, y: ny });
        }
        pushEvent(ctx, { type: 'SHOCKWAVE', center: payload.origin, tiles: blast, color: '#f43f5e' });
        for (const t of blast) {
          const e = state.enemies.find((en) => en.hp > 0 && en.x === t.x && en.y === t.y);
          if (e) {
            hitEnemies.push(e);
            dealDamageToEnemy(state, e, Math.max(2, Math.round(baseDmg * 0.85)), '语法起爆', ctx, { pierceArmor: isPierce });
          }
        }
        effectCenter = payload.origin;
      }
      break;
    }

    case 'PULL_VORTEX': {
      const center = primaryEnemy ? { x: primaryEnemy.x, y: primaryEnemy.y } : payload.origin;
      effectCenter = center;
      for (const e of getLivingEnemies(state)) {
        const dist = manhattan(center, e);
        if (dist >= 1 && dist <= 3) {
          const pullDir = unitDir(e, center);
          const nx = e.x + pullDir.dx;
          const ny = e.y + pullDir.dy;
          if (inBounds(nx, ny) && !isTileBlockingMovement(state.grid[ny][nx]) && !isTileOccupied(state, nx, ny, e.id)) {
            const from = { x: e.x, y: e.y };
            e.x = nx;
            e.y = ny;
            shiftEnemyIntent(state, e, nx - from.x, ny - from.y);
            pushEvent(ctx, { type: 'KNOCKBACK', targetId: e.id, from, to: { x: nx, y: ny }, slammedWall: false, hitVoid: false });
          }
          hitEnemies.push(e);
          dealDamageToEnemy(state, e, Math.max(2, Math.round(baseDmg * 0.75)), '引力聚拢', ctx, { pierceArmor: isPierce });
          const rune = getRuneAt(state, e.x, e.y);
          if (rune && e.hp > 0) triggerRuneStep(state, e, rune, ctx);
        }
      }
      break;
    }

    case 'CHARGE_SHIELD': {
      const shieldGain = safeInt(2 + Math.round(baseDmg * 0.3), 2);
      grantPlayerShield(state, shieldGain, '语法构盾', ctx);
      effectCenter = { x: state.player.x, y: state.player.y };
      if (primaryEnemy && manhattan(state.player, primaryEnemy) <= 2) {
        hitEnemies.push(primaryEnemy);
        dealDamageToEnemy(state, primaryEnemy, Math.max(2, Math.round(baseDmg * 0.55)), '护盾震击', ctx, {
          pierceArmor: isPierce,
        });
      }
      break;
    }

    case 'CHAIN_ZAP': {
      const hits = fireArcChain(state, payload.origin, baseDmg, 3, ctx);
      hitEnemies.push(...hits);
      if (hits[0]) effectCenter = { x: hits[0].x, y: hits[0].y };
      break;
    }

    case 'TELEPORT_SWAP': {
      // Blink to a safe tile within distance 2 not targeted by enemy intents
      const danger = new Set<string>();
      for (const e of getLivingEnemies(state)) {
        for (const t of e.intent.targetTiles) danger.add(coordKey(t.x, t.y));
      }
      let bestTile: Coord | null = null;
      let bestScore = -Infinity;
      for (let y = 0; y < GRID_SIZE; y++) {
        for (let x = 0; x < GRID_SIZE; x++) {
          const d = manhattan(state.player, { x, y });
          if (d < 1 || d > 2) continue;
          if (isTileBlockingMovement(state.grid[y][x]) || state.grid[y][x] === 'magma') continue;
          if (isTileOccupied(state, x, y)) continue;
          const safeBonus = danger.has(coordKey(x, y)) ? -10 : 10;
          const score = safeBonus - d;
          if (score > bestScore) {
            bestScore = score;
            bestTile = { x, y };
          }
        }
      }
      const oldPos = { x: state.player.x, y: state.player.y };
      if (bestTile) {
        state.player.prevX = oldPos.x;
        state.player.prevY = oldPos.y;
        state.player.x = bestTile.x;
        state.player.y = bestTile.y;
        pushEvent(ctx, { type: 'MOVE', actor: 'player', from: oldPos, to: bestTile });
      }
      if (primaryEnemy) {
        hitEnemies.push(primaryEnemy);
        dealDamageToEnemy(state, primaryEnemy, Math.max(2, Math.round(baseDmg * 0.75)), '相位冲击', ctx, {
          pierceArmor: isPierce,
        });
      }
      effectCenter = oldPos;
      break;
    }

    case 'BROADCAST_ALL': {
      const dmg = Math.max(2, Math.round(baseDmg * 0.65));
      for (const e of getLivingEnemies(state)) {
        hitEnemies.push(e);
        dealDamageToEnemy(state, e, dmg, '全场语法广播', ctx, { pierceArmor: isPierce });
      }
      effectCenter = { x: state.player.x, y: state.player.y };
      break;
    }

    case 'SIPHON_CORE': {
      if (primaryEnemy) {
        hitEnemies.push(primaryEnemy);
        const dealt = dealDamageToEnemy(state, primaryEnemy, Math.max(3, Math.round(baseDmg * 0.85)), '虹吸射线', ctx, {
          pierceArmor: true,
        });
        if (dealt > 0) {
          healPlayer(state, Math.max(2, Math.floor(dealt * 0.45)), '虹吸修复', ctx);
        }
        effectCenter = { x: primaryEnemy.x, y: primaryEnemy.y };
      } else {
        healPlayer(state, 2, '虹吸修复', ctx);
      }
      break;
    }
  }

  applyModifierExtras(state, modId, effectCenter, hitEnemies, baseDmg, dir, ctx);

  // ECHO_TWICE modifier triggers one attenuated echo pass safely (only when powerScale === 1.0)
  if (modId === 'ECHO_TWICE' && powerScale === 1.0 && ctx.depth < MAX_CHAIN_DEPTH - 1) {
    ctx.depth += 1;
    executeCompiledRule(state, ast, payload, ctx, 0.65);
    ctx.depth -= 1;
  }
}

function dispatchTrigger(state: GameState, payload: TriggerPayload, ctx: ExecContext): void {
  if (ctx.depth >= MAX_CHAIN_DEPTH || ctx.events.length >= MAX_EVENTS_PER_ACTION) return;
  if (state.phase !== 'battle' || state.player.hp <= 0) return;

  for (const ast of state.compiledRules) {
    if (!ast.enabled || !ast.valid) continue;
    if (ast.trigger.id !== payload.triggerId) continue;
    if (ctx.slotExecCounts[ast.slotIndex] >= 3) continue; // Prevents same-slot ping-pong
    if (ctx.depth >= MAX_CHAIN_DEPTH || ctx.events.length >= MAX_EVENTS_PER_ACTION) break;

    ctx.slotExecCounts[ast.slotIndex] += 1;
    ctx.depth += 1;
    ctx.chainCount += 1;
    state.stats.rulesTriggered += 1;
    state.stats.triggerCounts[payload.triggerId] = (state.stats.triggerCounts[payload.triggerId] ?? 0) + 1;
    if (ctx.chainCount > state.stats.maxChainInAction) {
      state.stats.maxChainInAction = ctx.chainCount;
    }

    pushEvent(ctx, {
      type: 'RULE_TRIGGER',
      slotIndex: ast.slotIndex,
      triggerId: payload.triggerId,
      verbId: ast.verb.id as VerbId,
      modifierId: ast.modifier.id as ModifierId,
      formula: ast.formula,
      chainDepth: ctx.chainCount,
    });

    executeCompiledRule(state, ast, payload, ctx, 1.0);

    if (
      hasRelic(state, 'RECURSION_CAPACITOR') &&
      ctx.chainCount >= 2 &&
      !ctx.recursionShieldGranted
    ) {
      ctx.recursionShieldGranted = true;
      grantPlayerShield(state, 3, '递归电容核心', ctx);
    }

    ctx.depth -= 1;
  }
}

function generateRewards(state: GameState): RewardOption[] {
  const rng = new SeededRNG(state.rngState + state.floor * 1337);
  const ownedTokens = new Set<AnyTokenId>([
    ...state.inventory,
    ...state.rules.flatMap((r) => [r.triggerId, r.verbId, r.modifierId]),
  ]);

  const unownedTokens = ALL_TOKEN_LIST.filter((t) => !ownedTokens.has(t.id));
  const tokenPool = unownedTokens.length > 0 ? unownedTokens : ALL_TOKEN_LIST;
  const pickedToken = rng.pick(tokenPool);

  const unownedRelics = RELIC_LIST.filter((r) => !state.relics.includes(r.id));
  const secondChoice: RewardOption =
    unownedRelics.length > 0
      ? (() => {
          const rel = rng.pick(unownedRelics);
          return {
            id: `rw_relic_${rel.id}`,
            kind: 'relic',
            title: `遗物 · ${rel.name}`,
            subtitle: rel.shortTag,
            description: rel.description,
            relicId: rel.id,
          };
        })()
      : (() => {
          const altPool = tokenPool.filter((t) => t.id !== pickedToken.id);
          const altToken = rng.pick(altPool.length > 0 ? altPool : ALL_TOKEN_LIST);
          return {
            id: `rw_token2_${altToken.id}`,
            kind: 'token',
            title: `词元 · [${altToken.name}]`,
            subtitle: `${altToken.code} · ${altToken.kind === 'trigger' ? '主语' : altToken.kind === 'verb' ? '动词' : '宾语'}`,
            description: altToken.description,
            tokenId: altToken.id,
          };
        })();

  const upgradeableSlot = state.rules.findIndex((r) => !r.upgraded);
  const thirdChoice: RewardOption =
    upgradeableSlot >= 0 && state.player.hp > Math.floor(state.player.maxHp * 0.55)
      ? {
          id: `rw_upg_${upgradeableSlot}`,
          kind: 'upgrade_slot',
          title: `超频规则槽 #${upgradeableSlot + 1}`,
          subtitle: '永久威力 +25% · 回复 +6 生命',
          description: `将第 ${upgradeableSlot + 1} 条语法规则槽永久超频（★OVERCLOCK），并修复 6 点生命。`,
          slotIndex: upgradeableSlot,
          healAmount: 6,
        }
      : {
          id: `rw_repair_${state.floor}`,
          kind: 'repair',
          title: '熔炉核心重铸',
          subtitle: '生命上限 +4 · 回复 +8 生命',
          description: '强化编译核心结构，立即提升最大生命值并恢复耐久。',
          maxHpBonus: 4,
          healAmount: 8,
        };

  state.rngState = rng.state;

  return [
    {
      id: `rw_token_${pickedToken.id}`,
      kind: 'token',
      title: `词元 · [${pickedToken.name}]`,
      subtitle: `${pickedToken.code} · ${pickedToken.kind === 'trigger' ? '主语/触发器' : pickedToken.kind === 'verb' ? '动词/动作' : '宾语/修饰'}`,
      description: pickedToken.description,
      tokenId: pickedToken.id,
    },
    secondChoice,
    thirdChoice,
  ];
}

function checkBattleOutcome(state: GameState, ctx: ExecContext): void {
  if (state.phase !== 'battle') return;

  if (state.player.hp <= 0) {
    state.phase = 'defeat';
    pushEvent(ctx, { type: 'GAME_OVER', floor: state.floor, score: state.stats.score });
    appendLog(state, `✖ 编译核心崩解于第 ${state.floor} 层`);
    return;
  }

  const remaining = getLivingEnemies(state);
  if (remaining.length === 0) {
    const floorBonus = state.floor * 150 + state.player.hp * 5;
    state.stats.score += floorBonus;
    pushEvent(ctx, { type: 'FLOOR_CLEAR', floor: state.floor, scoreGain: floorBonus });

    if (state.floor >= TOTAL_FLOORS) {
      state.phase = 'victory';
      state.stats.score += 1000;
      pushEvent(ctx, { type: 'VICTORY', floor: state.floor, score: state.stats.score });
      appendLog(state, `★ 击败 AXIOM-0！通关全 6 层！总分 ${state.stats.score}`);
    } else {
      state.phase = 'reward';
      state.rewards = generateRewards(state);
      appendLog(state, `✦ 清空第 ${state.floor} 层！请选择战后编译强化`);
    }
  }
}

function createExecContext(state: GameState): ExecContext {
  return {
    events: [],
    depth: 0,
    chainCount: 0,
    slotExecCounts: state.rules.map(() => 0),
    recursionShieldGranted: false,
  };
}

export function swapRuleToken(
  inputState: GameState,
  slotIndex: number,
  kind: TokenKind,
  tokenId: AnyTokenId,
): GameState {
  if (inputState.phase !== 'battle' && inputState.phase !== 'reward') return inputState;
  const state = cloneState(inputState);
  const slot = state.rules[slotIndex];
  const token = ALL_TOKENS[tokenId];
  if (!slot || !token || token.kind !== kind) return inputState;

  const invIdx = state.inventory.indexOf(tokenId);
  if (invIdx === -1) return inputState;

  let previousToken: AnyTokenId;
  if (kind === 'trigger') {
    previousToken = slot.triggerId;
    slot.triggerId = tokenId as TriggerId;
  } else if (kind === 'verb') {
    previousToken = slot.verbId;
    slot.verbId = tokenId as VerbId;
  } else {
    previousToken = slot.modifierId;
    slot.modifierId = tokenId as ModifierId;
  }

  state.inventory.splice(invIdx, 1);
  if (previousToken !== tokenId) {
    state.inventory.push(previousToken);
  }
  state.compiledRules = compileRules(state.rules);
  appendLog(state, `⚙ 重编译规则 #${slotIndex + 1}：${state.compiledRules[slotIndex].explanation}`);
  return state;
}

export function toggleRuleSlot(inputState: GameState, slotIndex: number): GameState {
  const state = cloneState(inputState);
  if (!state.rules[slotIndex]) return inputState;
  state.rules[slotIndex].enabled = !state.rules[slotIndex].enabled;
  state.compiledRules = compileRules(state.rules);
  return state;
}

export function undoLastAction(inputState: GameState): GameState {
  if (inputState.phase !== 'battle' || inputState.undoStack.length === 0) return inputState;
  const state = cloneState(inputState);
  const stack = [...inputState.undoStack];
  const snap = stack.pop()!;
  state.player = { ...snap.player, facing: { ...snap.player.facing } };
  state.enemies = snap.enemies.map((e) => ({
    ...e,
    facing: { ...e.facing },
    intent: {
      ...e.intent,
      direction: e.intent.direction ? { ...e.intent.direction } : undefined,
      targetTiles: e.intent.targetTiles.map((c) => ({ ...c })),
    },
  }));
  state.runes = snap.runes.map((r) => ({ ...r }));
  state.rules = snap.rules.map((r) => ({ ...r }));
  state.inventory = [...snap.inventory];
  state.turn = snap.turn;
  state.rngState = snap.rngState;
  state.nextEntitySeq = snap.nextEntitySeq;
  state.stats = { ...snap.stats, triggerCounts: { ...snap.stats.triggerCounts } };
  state.combatLog = [...snap.combatLog];
  state.compiledRules = compileRules(state.rules);
  state.undoStack = stack;
  state.actionEventsLast = [];
  appendLog(state, '↩ 已回滚上一步行动');
  return state;
}

export function stepPlayerAction(
  inputState: GameState,
  action: PlayerAction,
  opts: { recordUndo?: boolean } = { recordUndo: true },
): { state: GameState; events: GameEvent[] } {
  if (inputState.phase !== 'battle') {
    return { state: inputState, events: [] };
  }

  const state = cloneState(inputState);
  const ctx = createExecContext(state);

  if (action.type === 'END_TURN') {
    state.undoStack = [];
    resolveEndTurn(state, ctx);
    state.actionEventsLast = ctx.events;
    return { state, events: ctx.events };
  }

  if (state.player.ap <= 0) {
    return { state: inputState, events: [] };
  }

  if (opts.recordUndo) {
    state.undoStack = [...inputState.undoStack.slice(-5), createSnapshot(inputState)];
  }

  if (action.type === 'MOVE') {
    const validMoves = getValidMoves(state);
    const isValid = validMoves.some((m) => m.x === action.to.x && m.y === action.to.y);
    if (!isValid) return { state: inputState, events: [] };

    const from: Coord = { x: state.player.x, y: state.player.y };
    state.player.prevX = from.x;
    state.player.prevY = from.y;
    state.player.facing = unitDir(from, action.to, state.player.facing);
    state.player.x = action.to.x;
    state.player.y = action.to.y;
    state.player.ap -= 1;

    pushEvent(ctx, { type: 'MOVE', actor: 'player', from, to: action.to });
    appendLog(state, `➤ 移动至 (${action.to.x + 1},${action.to.y + 1})`);

    // Stepping into magma burns player slightly (2 dmg)
    if (state.grid[action.to.y][action.to.x] === 'magma') {
      damagePlayer(state, 2, '熔岩灼伤', null, ctx);
    }

    if (state.player.hp > 0) {
      dispatchTrigger(
        state,
        {
          triggerId: 'ON_MOVE',
          origin: from,
          direction: state.player.facing,
        },
        ctx,
      );
    }
  } else if (action.type === 'STRIKE') {
    const validTargets = getValidStrikeTargets(state);
    const target = validTargets.find((e) => e.id === action.targetId);
    if (!target) return { state: inputState, events: [] };

    const dir = unitDir(state.player, target, state.player.facing);
    state.player.facing = dir;
    state.player.ap -= 1;

    pushEvent(ctx, {
      type: 'ATTACK',
      from: { x: state.player.x, y: state.player.y },
      to: { x: target.x, y: target.y },
      targetId: target.id,
      damage: BASE_STRIKE_DAMAGE,
    });
    appendLog(state, `⚔ 脉冲斩击 ${target.name}`);

    dealDamageToEnemy(state, target, BASE_STRIKE_DAMAGE, '脉冲斩击', ctx);
    if (target.hp > 0) {
      applyKnockbackToEnemy(state, target, dir, 1, ctx);
    }

    dispatchTrigger(
      state,
      {
        triggerId: 'ON_ATTACK',
        origin: { x: target.x, y: target.y },
        direction: dir,
        targetEnemyId: target.id,
      },
      ctx,
    );
  } else if (action.type === 'FOCUS') {
    if (state.player.focusUsedThisTurn) return { state: inputState, events: [] };
    state.player.ap -= 1;
    state.player.focusUsedThisTurn = true;
    grantPlayerShield(state, 4, '凝盾聚焦', ctx);
    appendLog(state, '🛡 凝盾聚焦：+4 护盾');
  }

  checkBattleOutcome(state, ctx);
  state.actionEventsLast = ctx.events;
  return { state, events: ctx.events };
}

function resolveEndTurn(state: GameState, ctx: ExecContext): void {
  // 1. Trigger ON_TURN_END and ON_LOW_HP
  dispatchTrigger(
    state,
    {
      triggerId: 'ON_TURN_END',
      origin: { x: state.player.x, y: state.player.y },
      direction: state.player.facing,
    },
    ctx,
  );
  if (state.player.hp > 0 && state.player.hp <= Math.floor(state.player.maxHp * 0.5)) {
    dispatchTrigger(
      state,
      {
        triggerId: 'ON_LOW_HP',
        origin: { x: state.player.x, y: state.player.y },
        direction: state.player.facing,
      },
      ctx,
    );
  }

  checkBattleOutcome(state, ctx);
  if (state.phase !== 'battle') return;

  // 2. Resolve enemy telegraphed intents
  const actingEnemies = [...getLivingEnemies(state)];
  for (const enemy of actingEnemies) {
    if (enemy.hp <= 0 || state.player.hp <= 0 || state.phase !== 'battle') continue;
    const intent = enemy.intent;

    if (intent.type === 'shield_ally') {
      enemy.shield = Math.min(14, enemy.shield + 4);
      pushEvent(ctx, { type: 'SHIELD', targetId: enemy.id, pos: { x: enemy.x, y: enemy.y }, amount: 4, source: '护盾阵列' });
      for (const ally of getLivingEnemies(state)) {
        if (ally.id !== enemy.id && manhattan(enemy, ally) <= 3) {
          ally.shield = Math.min(14, ally.shield + 4);
          pushEvent(ctx, { type: 'SHIELD', targetId: ally.id, pos: { x: ally.x, y: ally.y }, amount: 4, source: '护盾阵列' });
        }
      }
      continue;
    }

    if (intent.type === 'summon') {
      enemy.shield = Math.min(16, enemy.shield + 4);
      const spawnCandidates: Coord[] = [];
      for (const d of CARDINAL_DIRS) {
        const sx = enemy.x + d.dx;
        const sy = enemy.y + d.dy;
        if (inBounds(sx, sy) && !isTileBlockingMovement(state.grid[sy][sx]) && !isTileOccupied(state, sx, sy)) {
          spawnCandidates.push({ x: sx, y: sy });
        }
      }
      if (spawnCandidates.length > 0 && getLivingEnemies(state).length < 5) {
        const spot = spawnCandidates[0];
        const summoned = spawnEnemy(state, 'stalker', spot, 0.8);
        summoned.intent = planEnemyIntent(state, summoned);
        state.enemies.push(summoned);
        pushEvent(ctx, { type: 'ENEMY_SPAWN', enemyId: summoned.id, pos: spot, name: summoned.name });
        appendLog(state, `⚠ ${enemy.name} 召唤了 ${summoned.name}`);
      }
      continue;
    }

    // Visual beam / shockwave event for attack
    if (intent.type === 'beam' && intent.targetTiles.length > 0) {
      pushEvent(ctx, {
        type: 'BEAM',
        from: { x: enemy.x, y: enemy.y },
        to: intent.targetTiles[intent.targetTiles.length - 1],
        tiles: intent.targetTiles,
        color: '#f43f5e',
      });
    } else if ((intent.type === 'cross' || intent.type === 'boss_nova') && intent.targetTiles.length > 0) {
      pushEvent(ctx, {
        type: 'SHOCKWAVE',
        center: intent.targetTiles[0],
        tiles: intent.targetTiles,
        color: '#f43f5e',
      });
    }

    const hitsPlayer = intent.targetTiles.some((t) => t.x === state.player.x && t.y === state.player.y);
    if (hitsPlayer && intent.damage > 0) {
      damagePlayer(state, intent.damage, enemy.name, enemy, ctx);
    }
    checkBattleOutcome(state, ctx);
  }

  if (state.phase !== 'battle') return;

  // 3. Thermal Sink relic (heal if shield remains at end of enemy resolution)
  if (hasRelic(state, 'THERMAL_SINK') && state.player.shield > 0) {
    healPlayer(state, 2, '热沉回收炉', ctx);
  }

  // 4. Burn/status ticks, enemy Layer 1 movement & Layer 2 next-turn intent planning
  for (const enemy of [...getLivingEnemies(state)]) {
    if (enemy.hp <= 0) continue;

    // Burn damage
    if (enemy.burn > 0) {
      const burnDmg = Math.min(4, enemy.burn);
      enemy.burn -= 1;
      dealDamageToEnemy(state, enemy, burnDmg, '熔炉灼烧', ctx, { pierceArmor: true });
      if (enemy.hp <= 0) continue;
    }

    // Layer 1 AI move
    const nextPos = chooseEnemyMove(state, enemy);
    if (nextPos.x !== enemy.x || nextPos.y !== enemy.y) {
      const from = { x: enemy.x, y: enemy.y };
      enemy.x = nextPos.x;
      enemy.y = nextPos.y;
      pushEvent(ctx, { type: 'MOVE', actor: enemy.id, from, to: nextPos });

      if (state.grid[nextPos.y][nextPos.x] === 'magma') {
        dealDamageToEnemy(state, enemy, 3, '熔岩灼烧', ctx, { pierceArmor: true });
      }
      const rune = getRuneAt(state, nextPos.x, nextPos.y);
      if (rune && enemy.hp > 0) {
        triggerRuneStep(state, enemy, rune, ctx);
      }
    }

    // Tick down status counters
    if (enemy.frozen > 0) enemy.frozen -= 1;
    if (enemy.vulnerable > 0) enemy.vulnerable -= 1;
  }

  checkBattleOutcome(state, ctx);
  if (state.phase !== 'battle') return;

  // 5. Decay runes TTL
  state.runes = state.runes
    .map((r) => ({ ...r, ttl: r.ttl - 1 }))
    .filter((r) => r.ttl > 0);

  // 6. Start next player turn (shield decays to 25% so shield timing stays tactical)
  state.turn += 1;
  state.stats.totalTurns += 1;
  state.player.shield = Math.floor(state.player.shield * 0.25);
  state.player.ap =
    state.player.maxAp + (hasRelic(state, 'OVERCLOCK_CORE') && state.turn % 2 === 0 ? 1 : 0);
  state.player.focusUsedThisTurn = false;
  state.player.apSurgeUsedThisTurn = false;
  state.player.astCacheUsedThisTurn = false;
  state.player.moveArcUsedThisTurn = false;

  // Anti-stall Arena Entropy Collapse on extreme marathon turns (>= 15 on a single floor)
  if (state.turn >= 15) {
    appendLog(state, '⚠ 熵域坍缩：全场承受 2 点过载腐蚀');
    damagePlayer(state, 2, '熵域坍缩', null, ctx);
    for (const enemy of [...getLivingEnemies(state)]) {
      if (enemy.hp > 0) {
        dealDamageToEnemy(state, enemy, 2, '熵域坍缩', ctx, { pierceArmor: true });
      }
    }
    checkBattleOutcome(state, ctx);
    if (state.phase !== 'battle') return;
  }

  // Plan transparent intents for all surviving enemies
  for (const enemy of getLivingEnemies(state)) {
    enemy.intent = planEnemyIntent(state, enemy);
  }

  pushEvent(ctx, { type: 'TURN_START', turn: state.turn, ap: state.player.ap });
  appendLog(state, `── 第 ${state.turn} 回合开始 (${state.player.ap} AP) ──`);
}

export function previewPlayerAction(state: GameState, action: PlayerAction): ActionPreview {
  const empty: ActionPreview = {
    valid: false,
    apCost: 0,
    affectedTiles: [],
    damageByTarget: {},
    killedIds: [],
    knockbackMoves: [],
    forgedRunes: [],
    triggeredSlots: [],
    playerShieldDelta: 0,
    playerHpDelta: 0,
    totalDamage: 0,
    chainCount: 0,
    events: [],
  };
  if (state.phase !== 'battle') return empty;
  if (action.type !== 'END_TURN' && state.player.ap <= 0) return empty;

  const { state: sim, events } = stepPlayerAction(state, action, { recordUndo: false });
  if (sim === state) return empty;

  const damageByTarget: Record<string, number> = {};
  const killedIds: string[] = [];
  const knockbackMoves: ActionPreview['knockbackMoves'] = [];
  const forgedRunes: Coord[] = [];
  const triggeredSet = new Set<number>();
  const tileMap = new Map<string, Coord>();
  let totalDamage = 0;
  let chainCount = 0;

  const addTile = (c: Coord) => tileMap.set(coordKey(c.x, c.y), c);

  for (const ev of events) {
    if (ev.type === 'MOVE' && ev.actor === 'player') {
      addTile(ev.to);
    } else if (ev.type === 'DAMAGE' && ev.targetId !== 'player') {
      damageByTarget[ev.targetId] = (damageByTarget[ev.targetId] ?? 0) + ev.amount;
      totalDamage += ev.amount;
      addTile(ev.pos);
    } else if (ev.type === 'ENEMY_DEATH') {
      killedIds.push(ev.enemyId);
    } else if (ev.type === 'KNOCKBACK' && ev.targetId !== 'player') {
      knockbackMoves.push({
        targetId: ev.targetId,
        from: ev.from,
        to: ev.to,
        slammedWall: ev.slammedWall,
        hitVoid: ev.hitVoid,
      });
      addTile(ev.to);
    } else if (ev.type === 'RUNE_FORGE') {
      forgedRunes.push({ x: ev.rune.x, y: ev.rune.y });
      addTile({ x: ev.rune.x, y: ev.rune.y });
    } else if (ev.type === 'BEAM' || ev.type === 'SHOCKWAVE') {
      for (const t of ev.tiles) addTile(t);
    } else if (ev.type === 'ARC_LIGHTNING') {
      for (const p of ev.points) addTile(p);
    } else if (ev.type === 'RULE_TRIGGER') {
      triggeredSet.add(ev.slotIndex);
      chainCount += 1;
    }
  }

  return {
    valid: true,
    apCost: action.type === 'END_TURN' ? 0 : 1,
    affectedTiles: [...tileMap.values()],
    damageByTarget,
    killedIds,
    knockbackMoves,
    forgedRunes,
    triggeredSlots: [...triggeredSet],
    playerShieldDelta: sim.player.shield - state.player.shield,
    playerHpDelta: sim.player.hp - state.player.hp,
    totalDamage,
    chainCount,
    events,
  };
}

export function pickReward(inputState: GameState, rewardIndex: number): GameState {
  if (inputState.phase !== 'reward') return inputState;
  const reward = inputState.rewards[rewardIndex];
  if (!reward) return inputState;

  const state = cloneState(inputState);
  if (reward.kind === 'token' && reward.tokenId) {
    state.inventory.push(reward.tokenId);
    appendLog(state, `✦ 获得新词元：[${ALL_TOKENS[reward.tokenId].name}]`);
  } else if (reward.kind === 'relic' && reward.relicId) {
    if (!state.relics.includes(reward.relicId)) {
      state.relics.push(reward.relicId);
      appendLog(state, `✦ 获得遗物：${RELICS[reward.relicId].name}`);
    }
  } else if (reward.kind === 'upgrade_slot' && reward.slotIndex !== undefined) {
    if (state.rules[reward.slotIndex]) {
      state.rules[reward.slotIndex].upgraded = true;
    }
    if (reward.healAmount) {
      state.player.hp = Math.min(state.player.maxHp, state.player.hp + reward.healAmount);
    }
    appendLog(state, `★ 规则槽 #${reward.slotIndex + 1} 已超频！`);
  } else if (reward.kind === 'repair') {
    state.player.maxHp += reward.maxHpBonus ?? 6;
    state.player.hp = Math.min(state.player.maxHp, state.player.hp + (reward.healAmount ?? 12));
    appendLog(state, `♥ 熔炉核心重铸：生命 ${state.player.hp}/${state.player.maxHp}`);
  }

  // Standard between-floor nanite repair (+2 HP)
  state.player.hp = Math.min(state.player.maxHp, state.player.hp + 2);
  setupFloor(state, state.floor + 1);
  return state;
}

export function validateStateInvariants(state: GameState): string[] {
  const issues: string[] = [];
  const checkFinite = (label: string, val: number) => {
    if (!Number.isFinite(val)) issues.push(`Non-finite ${label}: ${val}`);
  };

  checkFinite('player.hp', state.player.hp);
  checkFinite('player.maxHp', state.player.maxHp);
  checkFinite('player.shield', state.player.shield);
  checkFinite('player.ap', state.player.ap);
  checkFinite('stats.score', state.stats.score);
  checkFinite('stats.damageDealt', state.stats.damageDealt);

  if (state.player.hp < 0 || state.player.hp > state.player.maxHp) {
    issues.push(`Invalid player.hp=${state.player.hp} maxHp=${state.player.maxHp}`);
  }
  if (!inBounds(state.player.x, state.player.y)) {
    issues.push(`Player out of bounds: (${state.player.x},${state.player.y})`);
  }

  const occupied = new Set<string>([coordKey(state.player.x, state.player.y)]);
  for (const e of state.enemies) {
    checkFinite(`enemy(${e.id}).hp`, e.hp);
    checkFinite(`enemy(${e.id}).shield`, e.shield);
    if (e.hp < 0) issues.push(`Negative enemy hp: ${e.id}=${e.hp}`);
    if (e.hp > 0) {
      if (!inBounds(e.x, e.y)) issues.push(`Living enemy out of bounds: ${e.id} (${e.x},${e.y})`);
      const k = coordKey(e.x, e.y);
      if (occupied.has(k)) issues.push(`Overlapping living entities at ${k}`);
      occupied.add(k);
    }
  }

  for (const r of state.runes) {
    if (!inBounds(r.x, r.y)) issues.push(`Rune out of bounds: ${r.id}`);
    checkFinite(`rune(${r.id}).power`, r.power);
  }

  return issues;
}
