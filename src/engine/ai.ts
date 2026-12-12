import { GRID_SIZE } from './types.ts';
import type {
  Coord,
  Direction,
  EnemyIntent,
  EnemyState,
  GameState,
  TileType,
} from './types.ts';

export const CARDINAL_DIRS: readonly Direction[] = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
];

export function inBounds(x: number, y: number): boolean {
  return x >= 0 && x < GRID_SIZE && y >= 0 && y < GRID_SIZE;
}

export function manhattan(a: Coord, b: Coord): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

export function coordKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function isTileBlockingMovement(tile: TileType): boolean {
  return tile === 'wall' || tile === 'void';
}

export function isTileOccupied(
  state: GameState,
  x: number,
  y: number,
  ignoreEnemyId?: string,
): boolean {
  if (state.player.x === x && state.player.y === y) return true;
  for (const e of state.enemies) {
    if (e.hp > 0 && e.id !== ignoreEnemyId && e.x === x && e.y === y) return true;
  }
  return false;
}

export function traceBeamTiles(
  grid: TileType[][],
  from: Coord,
  dir: Direction,
  maxRange = GRID_SIZE,
): Coord[] {
  const tiles: Coord[] = [];
  let cx = from.x + dir.dx;
  let cy = from.y + dir.dy;
  let step = 0;
  while (inBounds(cx, cy) && step < maxRange) {
    if (grid[cy][cx] === 'wall') break;
    tiles.push({ x: cx, y: cy });
    cx += dir.dx;
    cy += dir.dy;
    step += 1;
  }
  return tiles;
}

export function hasClearAxisLine(grid: TileType[][], from: Coord, to: Coord): Direction | null {
  if (from.x !== to.x && from.y !== to.y) return null;
  if (from.x === to.x && from.y === to.y) return null;
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  let cx = from.x + dx;
  let cy = from.y + dy;
  while (inBounds(cx, cy)) {
    if (grid[cy][cx] === 'wall') return null;
    if (cx === to.x && cy === to.y) return { dx, dy };
    cx += dx;
    cy += dy;
  }
  return null;
}

export function getEnemyReachableTiles(state: GameState, enemy: EnemyState): Coord[] {
  const overdriveMove = state.turn >= 12 ? 1 : 0;
  const effectiveMove = (enemy.frozen > 0 ? Math.max(0, enemy.moveRange - 1) : enemy.moveRange) + overdriveMove;
  const visited = new Set<string>([coordKey(enemy.x, enemy.y)]);
  const result: Coord[] = [{ x: enemy.x, y: enemy.y }];
  if (effectiveMove <= 0) return result;

  const queue: Array<{ x: number; y: number; dist: number }> = [{ x: enemy.x, y: enemy.y, dist: 0 }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.dist >= effectiveMove) continue;
    for (const d of CARDINAL_DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const key = coordKey(nx, ny);
      if (!inBounds(nx, ny) || visited.has(key)) continue;
      if (isTileBlockingMovement(state.grid[ny][nx])) continue;
      if (isTileOccupied(state, nx, ny, enemy.id)) continue;
      visited.add(key);
      result.push({ x: nx, y: ny });
      queue.push({ x: nx, y: ny, dist: cur.dist + 1 });
    }
  }
  return result;
}

/**
 * Layer 1 Enemy AI: Tactical movement scoring (terrain avoidance, rune awareness, flanking coordination).
 */
export function chooseEnemyMove(state: GameState, enemy: EnemyState): Coord {
  const candidates = getEnemyReachableTiles(state, enemy);
  if (candidates.length <= 1) return { x: enemy.x, y: enemy.y };

  const player = state.player;
  const runeSet = new Set(state.runes.map((r) => coordKey(r.x, r.y)));
  const allies = state.enemies.filter((e) => e.hp > 0 && e.id !== enemy.id);

  let bestPos = candidates[0];
  let bestScore = -Infinity;

  for (const pos of candidates) {
    let score = 0;
    const dist = manhattan(pos, player);
    const tile = state.grid[pos.y][pos.x];

    // Terrain & rune hazard avoidance
    if (tile === 'magma') score -= 18;
    if (runeSet.has(coordKey(pos.x, pos.y))) score -= 13;

    // Slight preference to hold position if equal to reduce jitter
    if (pos.x === enemy.x && pos.y === enemy.y) score += 0.25;

    if (enemy.type === 'stalker' || enemy.type === 'elite_twins') {
      // Wants to close in and flank orthogonally opposite an ally
      score -= dist * 4.2;
      if (dist === 1) score += 10;
      if (enemy.type === 'elite_twins' && hasClearAxisLine(state.grid, pos, player)) {
        score += 4;
      }
      // Flanking synergy: reward approaching from an axis not crowded by allies
      for (const ally of allies) {
        const allyDist = manhattan(ally, player);
        if (allyDist <= 2) {
          const sameSideX = Math.sign(pos.x - player.x) === Math.sign(ally.x - player.x) && pos.x !== player.x;
          const sameSideY = Math.sign(pos.y - player.y) === Math.sign(ally.y - player.y) && pos.y !== player.y;
          if (!sameSideX && !sameSideY && dist <= 2) {
            score += 4.5;
          }
        }
      }
    } else if (enemy.type === 'prism') {
      // Ranged sniper: seek clean orthogonal line of sight at medium-long range
      const los = hasClearAxisLine(state.grid, pos, player);
      if (los) {
        score += 14;
      } else {
        // Minimize distance to align row or column
        const alignCost = Math.min(Math.abs(pos.x - player.x), Math.abs(pos.y - player.y));
        score -= alignCost * 4;
      }
      if (dist >= 3 && dist <= 6) score += 5;
      if (dist <= 1) score -= 8;
      // Avoid crowding directly onto another prism's lane
      for (const ally of allies) {
        if (ally.type === 'prism' && (ally.x === pos.x || ally.y === pos.y)) {
          score -= 3;
        }
      }
    } else if (enemy.type === 'sentinel') {
      // Tank / bodyguard: get within 1-2 tiles of player and stay near allies
      score -= Math.abs(dist - 1.5) * 3.5;
      for (const ally of allies) {
        if (manhattan(pos, ally) <= 2) score += 3.5;
      }
    } else if (enemy.type === 'weaver') {
      // Tactical controller: keep medium distance 2-4
      score -= Math.abs(dist - 3) * 3.5;
      if (dist <= 1) score -= 7;
    } else if (enemy.type === 'elite_conduit' || enemy.type === 'boss_axiom') {
      // Command center lanes + alignment pressure
      const centerDist = Math.abs(pos.x - 3.5) + Math.abs(pos.y - 3.5);
      score -= centerDist * 1.4;
      if (dist >= 2 && dist <= 4) score += 5;
      if (hasClearAxisLine(state.grid, pos, player)) score += 6;
      if (tile === 'conduit') score += 3;
    }

    // Deterministic tie-breaker
    score += (GRID_SIZE - pos.y) * 0.01 + (GRID_SIZE - pos.x) * 0.001;

    if (score > bestScore) {
      bestScore = score;
      bestPos = pos;
    }
  }

  return bestPos;
}

function effectiveDamage(state: GameState, enemy: EnemyState, bonus = 0): number {
  const floorBonus = state.floor >= 5 ? 2 : state.floor >= 2 ? 1 : 0;
  const entropyBonus = state.turn >= 10 ? Math.min(8, state.turn - 9) : 0;
  const raw = enemy.baseDamage + bonus + floorBonus + entropyBonus;
  return enemy.frozen > 0 ? Math.max(1, Math.floor(raw * 0.6)) : raw;
}

function pickBestCardinalDir(from: Coord, to: Coord): Direction {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return { dx: dx >= 0 ? 1 : -1, dy: 0 };
  }
  return { dx: 0, dy: dy >= 0 ? 1 : -1 };
}

function crossTiles(center: Coord, grid: TileType[][], radius = 1): Coord[] {
  const tiles: Coord[] = [];
  if (inBounds(center.x, center.y) && grid[center.y][center.x] !== 'wall') {
    tiles.push({ x: center.x, y: center.y });
  }
  for (const d of CARDINAL_DIRS) {
    for (let r = 1; r <= radius; r++) {
      const nx = center.x + d.dx * r;
      const ny = center.y + d.dy * r;
      if (!inBounds(nx, ny) || grid[ny][nx] === 'wall') break;
      tiles.push({ x: nx, y: ny });
    }
  }
  return tiles;
}

/**
 * Layer 2 Enemy AI: Plan transparent telegraphed intent for next enemy resolution phase.
 */
export function planEnemyIntent(state: GameState, enemy: EnemyState): EnemyIntent {
  const player = state.player;
  const dist = manhattan(enemy, player);
  const dir = pickBestCardinalDir(enemy, player);
  enemy.facing = dir;

  if (enemy.type === 'stalker') {
    const dmg = effectiveDamage(state, enemy);
    if (dist === 1) {
      // Sweeping melee cleave: player tile + perpendicular adjacent flanks
      const tiles: Coord[] = [{ x: player.x, y: player.y }];
      const perp1 = { x: player.x + dir.dy, y: player.y + dir.dx };
      const perp2 = { x: player.x - dir.dy, y: player.y - dir.dx };
      if (inBounds(perp1.x, perp1.y) && state.grid[perp1.y][perp1.x] !== 'wall') tiles.push(perp1);
      if (inBounds(perp2.x, perp2.y) && state.grid[perp2.y][perp2.x] !== 'wall') tiles.push(perp2);
      return {
        type: 'melee',
        targetTiles: tiles,
        damage: dmg,
        knockback: 0,
        direction: dir,
        label: `熵刃横斩 (${dmg})`,
      };
    }
    const tiles: Coord[] = [];
    for (let step = 1; step <= 2; step++) {
      const tx = enemy.x + dir.dx * step;
      const ty = enemy.y + dir.dy * step;
      if (!inBounds(tx, ty) || state.grid[ty][tx] === 'wall') break;
      tiles.push({ x: tx, y: ty });
    }
    return {
      type: 'melee',
      targetTiles: tiles.length > 0 ? tiles : [{ x: enemy.x, y: enemy.y }],
      damage: dmg,
      knockback: 0,
      direction: dir,
      label: `突刺威慑 (${dmg})`,
    };
  }

  if (enemy.type === 'prism') {
    const dmg = effectiveDamage(state, enemy);
    const los = hasClearAxisLine(state.grid, enemy, player);
    const beamDir = los ?? dir;
    enemy.facing = beamDir;
    const beamTiles = traceBeamTiles(state.grid, enemy, beamDir, GRID_SIZE);
    return {
      type: 'beam',
      targetTiles: beamTiles,
      damage: dmg,
      knockback: 0,
      direction: beamDir,
      label: `棱镜射线 (${dmg})`,
    };
  }

  if (enemy.type === 'sentinel') {
    const dmg = effectiveDamage(state, enemy);
    const woundedAlly = state.enemies.find(
      (a) => a.hp > 0 && a.id !== enemy.id && manhattan(enemy, a) <= 3 && a.shield < 4,
    );
    if (dist === 1) {
      return {
        type: 'melee',
        targetTiles: [{ x: player.x, y: player.y }],
        damage: dmg,
        knockback: 1,
        direction: dir,
        label: `重盾猛击 (${dmg})`,
      };
    }
    if (woundedAlly && state.turn % 3 === 1) {
      return {
        type: 'shield_ally',
        targetTiles: [{ x: enemy.x, y: enemy.y }, { x: woundedAlly.x, y: woundedAlly.y }],
        damage: 0,
        knockback: 0,
        label: '护盾阵列 (+4盾)',
      };
    }
    const tx = enemy.x + dir.dx;
    const ty = enemy.y + dir.dy;
    const tiles = inBounds(tx, ty) && state.grid[ty][tx] !== 'wall' ? [{ x: tx, y: ty }] : [];
    return {
      type: 'melee',
      targetTiles: tiles,
      damage: dmg,
      knockback: 1,
      direction: dir,
      label: `重盾压制 (${dmg})`,
    };
  }

  if (enemy.type === 'weaver') {
    const dmg = effectiveDamage(state, enemy);
    const tiles = crossTiles({ x: player.x, y: player.y }, state.grid, state.floor >= 4 ? 2 : 1);
    return {
      type: 'cross',
      targetTiles: tiles,
      damage: dmg,
      knockback: 0,
      label: `十字裂隙 (${dmg})`,
    };
  }

  if (enemy.type === 'elite_twins') {
    const dmg = effectiveDamage(state, enemy);
    const useBeam = (state.turn + (enemy.id.endsWith('1') ? 0 : 1)) % 2 === 0;
    if (useBeam) {
      const los = hasClearAxisLine(state.grid, enemy, player);
      const beamDir = los ?? dir;
      enemy.facing = beamDir;
      return {
        type: 'beam',
        targetTiles: traceBeamTiles(state.grid, enemy, beamDir, GRID_SIZE),
        damage: dmg,
        knockback: 1,
        direction: beamDir,
        label: `双子射线 (${dmg})`,
      };
    }
    const targetCenter = dist <= 2 ? { x: player.x, y: player.y } : { x: enemy.x + dir.dx, y: enemy.y + dir.dy };
    return {
      type: 'cross',
      targetTiles: crossTiles(targetCenter, state.grid, 1),
      damage: dmg,
      knockback: 1,
      direction: dir,
      label: `吞噬十字 (${dmg})`,
    };
  }

  if (enemy.type === 'elite_conduit') {
    const dmg = effectiveDamage(state, enemy);
    const livingCount = state.enemies.filter((e) => e.hp > 0).length;
    if (state.turn % 3 === 0 && state.turn <= 6 && livingCount < 4) {
      return {
        type: 'summon',
        targetTiles: [{ x: enemy.x, y: enemy.y }],
        damage: 0,
        knockback: 0,
        label: '召唤熵刃猎手',
      };
    }
    const tiles = crossTiles({ x: player.x, y: player.y }, state.grid, 2);
    return {
      type: 'cross',
      targetTiles: tiles,
      damage: dmg,
      knockback: 0,
      label: `逆熵震爆 (${dmg})`,
    };
  }

  // Boss: AXIOM-0
  const phase2 = enemy.bossPhase >= 2;
  const cycle = state.turn % 3;
  const livingCount = state.enemies.filter((e) => e.hp > 0).length;

  if (cycle === 2 && state.turn <= 6 && livingCount < 4 && !phase2) {
    return {
      type: 'summon',
      targetTiles: [{ x: enemy.x, y: enemy.y }],
      damage: 0,
      knockback: 0,
      label: '编译援军 + 护盾',
    };
  }

  if (cycle === 0 || (phase2 && state.turn % 2 === 0)) {
    const seen = new Set<string>();
    const tiles: Coord[] = [];
    const addTile = (c: Coord) => {
      const k = coordKey(c.x, c.y);
      if (!seen.has(k) && inBounds(c.x, c.y) && state.grid[c.y][c.x] !== 'wall') {
        seen.add(k);
        tiles.push(c);
      }
    };
    addTile({ x: player.x, y: player.y });
    const axisLen = phase2 ? 4 : 3;
    for (const d of CARDINAL_DIRS) {
      for (const t of traceBeamTiles(state.grid, player, d, axisLen)) {
        addTile(t);
      }
    }
    const dmg = effectiveDamage(state, enemy, phase2 ? 2 : 0);
    return {
      type: 'beam',
      targetTiles: tiles,
      damage: dmg,
      knockback: 1,
      direction: dir,
      label: phase2 ? `过载双轴射线 (${dmg})` : `语法锁链射线 (${dmg})`,
    };
  }

  const seen = new Set<string>();
  const tiles: Coord[] = [];
  for (const c of crossTiles({ x: player.x, y: player.y }, state.grid, phase2 ? 2 : 1)) {
    const k = coordKey(c.x, c.y);
    if (!seen.has(k)) {
      seen.add(k);
      tiles.push(c);
    }
  }
  if (phase2) {
    for (const d of CARDINAL_DIRS) {
      const bx = enemy.x + d.dx;
      const by = enemy.y + d.dy;
      const k = coordKey(bx, by);
      if (inBounds(bx, by) && state.grid[by][bx] !== 'wall' && !seen.has(k)) {
        seen.add(k);
        tiles.push({ x: bx, y: by });
      }
    }
  }
  const dmg = effectiveDamage(state, enemy, phase2 ? 1 : 0);
  return {
    type: 'boss_nova',
    targetTiles: tiles,
    damage: dmg,
    knockback: 1,
    direction: dir,
    label: phase2 ? `过载裂隙爆破 (${dmg})` : `词元坍缩 (${dmg})`,
  };
}
