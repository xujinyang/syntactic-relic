import { describe, expect, it } from 'vitest';
import {
  ARCHETYPE_LIST,
  chooseEnemyMove,
  createRun,
  pickReward,
  simulateFullRun,
  stepPlayerAction,
  validateStateInvariants,
} from '../src/engine/index.ts';

describe('Dual-Layer Enemy AI & Multi-Floor Campaign', () => {
  it('Enemy Layer 1 AI avoids stepping onto magma or player runes when safe alternatives exist', () => {
    const state = createRun('arc_forger', 'TEST-AI-AVOID');
    const stalker = state.enemies[0];
    stalker.x = 4;
    stalker.y = 4;
    state.player.x = 1;
    state.player.y = 4;
    state.grid[4][3] = 'magma';
    state.runes.push({ id: 'trap1', x: 4, y: 3, type: 'arc', power: 5, ttl: 4 });

    const nextPos = chooseEnemyMove(state, stalker);
    expect(state.grid[nextPos.y][nextPos.x]).not.toBe('magma');
    expect(nextPos.x === 4 && nextPos.y === 3).toBe(false);
  });

  it('transitions to reward phase on floor clear and advances to next floor after reward pick', () => {
    const state = createRun('kinetic_breaker', 'TEST-FLOOR-CLEAR');
    // Reduce all enemies except 1 to dead, leave 1 enemy at 1 HP in strike range
    state.enemies.forEach((e, idx) => {
      if (idx === 0) {
        e.x = state.player.x + 1;
        e.y = state.player.y;
        e.hp = 1;
        e.shield = 0;
      } else {
        e.hp = 0;
      }
    });

    const { state: cleared } = stepPlayerAction(state, { type: 'STRIKE', targetId: state.enemies[0].id });
    expect(cleared.phase).toBe('reward');
    expect(cleared.rewards).toHaveLength(3);

    const floor2 = pickReward(cleared, 0);
    expect(floor2.phase).toBe('battle');
    expect(floor2.floor).toBe(2);
    expect(floor2.enemies.length).toBeGreaterThanOrEqual(3);
    expect(validateStateInvariants(floor2)).toEqual([]);
  });

  it('triggers Boss AXIOM-0 Phase 2 transition cleanly at <= 50% HP', () => {
    let state = createRun('kinetic_breaker', 'TEST-BOSS-P2');
    // Fast-forward through floors 1..5 to reach floor 6 Boss
    for (let f = 1; f <= 5; f++) {
      state.enemies.forEach((e, idx) => {
        if (idx === 0) {
          e.x = state.player.x + 1;
          e.y = state.player.y;
          e.hp = 1;
          e.shield = 0;
        } else {
          e.hp = 0;
        }
      });
      const res = stepPlayerAction(state, { type: 'STRIKE', targetId: state.enemies[0].id });
      state = pickReward(res.state, 0);
    }
    expect(state.floor).toBe(6);
    const boss = state.enemies.find((e) => e.isBoss)!;
    expect(boss).toBeDefined();
    expect(boss.bossPhase).toBe(1);

    // Position boss in strike range with HP right above 50%
    boss.x = state.player.x + 1;
    boss.y = state.player.y;
    boss.shield = 0;
    boss.hp = Math.floor(boss.maxHp * 0.5) + 2;

    const { state: afterHit, events } = stepPlayerAction(state, { type: 'STRIKE', targetId: boss.id });
    const updatedBoss = afterHit.enemies.find((e) => e.isBoss)!;
    expect(updatedBoss.bossPhase).toBe(2);
    expect(events.some((e) => e.type === 'BOSS_PHASE' && e.phase === 2)).toBe(true);
    expect(validateStateInvariants(afterHit)).toEqual([]);
  });

  it('completes 60 headless bot runs across all 3 archetypes with 0 crashes, 0 infinite loops, 0 NaNs', () => {
    for (const arch of ARCHETYPE_LIST) {
      for (let i = 0; i < 20; i++) {
        const res = simulateFullRun(arch.id, `SMOKE-${arch.id}-${i}`, 'tactical');
        expect(res.crashed).toBe(false);
        expect(res.infiniteLoopGuardHit).toBe(false);
        expect(res.nanOrInvariantErrors).toBe(0);
        expect(res.floorReached).toBeGreaterThanOrEqual(1);
        expect(res.floorReached).toBeLessThanOrEqual(6);
      }
    }
  });
});
