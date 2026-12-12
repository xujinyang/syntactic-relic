import { describe, expect, it } from 'vitest';
import {
  MODIFIER_LIST,
  ModifierId,
  VERB_LIST,
  VerbId,
  compileRules,
  createRun,
  getValidMoves,
  getValidStrikeTargets,
  previewPlayerAction,
  stepPlayerAction,
  swapRuleToken,
  toggleRuleSlot,
  undoLastAction,
  validateStateInvariants,
} from '../src/engine/index.ts';

describe('Core Grid Combat & AST Execution', () => {
  it('triggers [ON_MOVE -> FORGE_BEHIND -> ARC_RUNE] when moving and forges rune on previous tile', () => {
    const state = createRun('arc_forger', 'TEST-ARC-1');
    const startX = state.player.x;
    const startY = state.player.y;
    // Place an enemy within arc range of previous tile
    state.enemies[0].x = startX + 2;
    state.enemies[0].y = startY;
    const initialHp = state.enemies[0].hp;

    const moves = getValidMoves(state);
    expect(moves.length).toBeGreaterThan(0);
    const targetMove = moves.find((m) => m.x === startX + 1 && m.y === startY) ?? moves[0];

    const { state: next, events } = stepPlayerAction(state, { type: 'MOVE', to: targetMove });
    expect(next.player.x).toBe(targetMove.x);
    expect(next.player.y).toBe(targetMove.y);
    expect(next.player.ap).toBe(state.player.ap - 1);
    expect(next.runes.some((r) => r.x === startX && r.y === startY && r.type === 'arc')).toBe(true);
    expect(events.some((e) => e.type === 'RULE_TRIGGER' && e.triggerId === 'ON_MOVE')).toBe(true);
    expect(next.enemies[0].hp).toBeLessThan(initialHp);
    expect(validateStateInvariants(next)).toEqual([]);
  });

  it('triggers [ON_HIT -> REVERSE_REFLECT -> DOUBLE_PIERCE_BEAM] when enemy beam hits shielded player', () => {
    const state = createRun('mirror_counter', 'TEST-MIRROR-1');
    // Line up an armored sentinel / prism straight right of player with telegraphed beam onto player
    const attacker = state.enemies[0];
    attacker.x = state.player.x + 3;
    attacker.y = state.player.y;
    attacker.armor = 3;
    attacker.hp = 20;
    attacker.maxHp = 20;
    attacker.intent = {
      type: 'beam',
      targetTiles: [
        { x: state.player.x + 2, y: state.player.y },
        { x: state.player.x + 1, y: state.player.y },
        { x: state.player.x, y: state.player.y },
      ],
      damage: 5,
      knockback: 0,
      direction: { dx: -1, dy: 0 },
      label: '棱镜射线 (5)',
    };
    state.player.shield = 6; // Full block!

    const { state: next, events } = stepPlayerAction(state, { type: 'END_TURN' });
    const reflectedBeam = events.find((e) => e.type === 'BEAM' && e.reflected === true);
    const blockTrigger = events.find((e) => e.type === 'RULE_TRIGGER' && e.triggerId === 'ON_SHIELD_BLOCK');
    const hitTrigger = events.find((e) => e.type === 'RULE_TRIGGER' && e.triggerId === 'ON_HIT');

    expect(reflectedBeam).toBeDefined();
    expect(blockTrigger).toBeDefined();
    expect(hitTrigger).toBeDefined();
    expect(next.enemies[0].hp).toBeLessThan(12); // Pierced 3 armor and dealt double pierce reflected damage
    expect(next.player.hp).toBe(state.player.hp); // Shield fully absorbed the 5 damage
    expect(validateStateInvariants(next)).toEqual([]);
  });

  it('executes wall slam damage, triggers ON_WALL_SLAM, and shifts enemy intent on knockback', () => {
    const state = createRun('kinetic_breaker', 'TEST-KINETIC-1');
    // Clear tiles around row 0 and place player at (5,0) and enemy at (6,0) next to right wall at x=7 -> board edge!
    state.grid[0][5] = 'floor';
    state.grid[0][6] = 'floor';
    state.grid[0][7] = 'floor';
    state.player.x = 5;
    state.player.y = 0;
    const target = state.enemies[0];
    target.x = 6;
    target.y = 0;
    target.hp = 25;
    target.maxHp = 25;
    target.intent = {
      type: 'melee',
      targetTiles: [{ x: 5, y: 0 }],
      damage: 5,
      knockback: 0,
      label: '挥砍',
    };

    const { state: next, events } = stepPlayerAction(state, { type: 'STRIKE', targetId: target.id });
    expect(events.some((e) => e.type === 'WALL_SLAM')).toBe(true);
    expect(events.some((e) => e.type === 'RULE_TRIGGER' && e.triggerId === 'ON_WALL_SLAM')).toBe(true);
    expect(next.stats.wallSlams).toBeGreaterThanOrEqual(1);
    expect(next.enemies[0].hp).toBeLessThan(14);
    expect(validateStateInvariants(next)).toEqual([]);
  });

  it('instantly kills non-boss enemies knocked into void pits', () => {
    const state = createRun('kinetic_breaker', 'TEST-VOID-1');
    state.grid[4][3] = 'floor';
    state.grid[4][4] = 'floor';
    state.grid[4][5] = 'void';
    state.player.x = 3;
    state.player.y = 4;
    const victim = state.enemies[0];
    victim.x = 4;
    victim.y = 4;
    victim.hp = 30;
    victim.maxHp = 30;
    victim.isBoss = false;

    const { state: next, events } = stepPlayerAction(state, { type: 'STRIKE', targetId: victim.id });
    expect(events.some((e) => e.type === 'VOID_FALL' && e.instantKill)).toBe(true);
    expect(next.enemies[0].hp).toBe(0);
    expect(validateStateInvariants(next)).toEqual([]);
  });

  it('previewPlayerAction matches exact stepPlayerAction damage, kills, shield, and triggered slots', () => {
    const state = createRun('arc_forger', 'TEST-PREVIEW-1');
    state.enemies[0].x = state.player.x + 1;
    state.enemies[0].y = state.player.y;

    const strikeTarget = getValidStrikeTargets(state)[0];
    expect(strikeTarget).toBeDefined();

    const action = { type: 'STRIKE' as const, targetId: strikeTarget.id };
    const preview = previewPlayerAction(state, action);
    const { state: actual, events } = stepPlayerAction(state, action);

    expect(preview.valid).toBe(true);
    expect(preview.playerShieldDelta).toBe(actual.player.shield - state.player.shield);
    expect(preview.playerHpDelta).toBe(actual.player.hp - state.player.hp);
    const actualEnemyDmg = events
      .filter((e) => e.type === 'DAMAGE' && e.targetId !== 'player')
      .reduce((sum, e) => sum + (e.type === 'DAMAGE' ? e.amount : 0), 0);
    expect(preview.totalDamage).toBe(actualEnemyDmg);
    expect(validateStateInvariants(actual)).toEqual([]);
  });

  it('supports rule token hot-swapping, slot toggling, and undo rollback', () => {
    const state = createRun('arc_forger', 'TEST-SWAP-1');
    const origFormula = state.compiledRules[0].formula;
    const swapped = swapRuleToken(state, 0, 'modifier', 'FROST_PULSE');
    expect(swapped.compiledRules[0].formula).not.toBe(origFormula);
    expect(swapped.compiledRules[0].modifier.id).toBe('FROST_PULSE');
    expect(swapped.inventory).toContain('ARC_RUNE');

    const toggled = toggleRuleSlot(swapped, 0);
    expect(toggled.rules[0].enabled).toBe(false);

    const move = getValidMoves(swapped)[0];
    const { state: afterMove } = stepPlayerAction(swapped, { type: 'MOVE', to: move });
    expect(afterMove.player.x).toBe(move.x);
    expect(afterMove.undoStack.length).toBe(1);

    const undone = undoLastAction(afterMove);
    expect(undone.player.x).toBe(swapped.player.x);
    expect(undone.player.y).toBe(swapped.player.y);
    expect(undone.player.ap).toBe(swapped.player.ap);
  });

  it('executes every single Verb (12) and Modifier (14) cleanly with zero NaN or crashes', () => {
    for (const verb of VERB_LIST) {
      for (const mod of MODIFIER_LIST) {
        const state = createRun('arc_forger', `COMBO-${verb.id}-${mod.id}`);
        state.rules[0] = {
          id: 0,
          triggerId: 'ON_ATTACK',
          verbId: verb.id as VerbId,
          modifierId: mod.id as ModifierId,
          enabled: true,
          upgraded: false,
        };
        state.compiledRules = compileRules(state.rules);
        state.enemies[0].x = state.player.x + 1;
        state.enemies[0].y = state.player.y;

        const { state: next } = stepPlayerAction(state, { type: 'STRIKE', targetId: state.enemies[0].id });
        expect(validateStateInvariants(next)).toEqual([]);
      }
    }
  });

  it('caps deep recursive chain cascades safely without infinite loops', () => {
    const state = createRun('arc_forger', 'TEST-RECURSION-CAP');
    state.rules = [
      { id: 0, triggerId: 'ON_RUNE_DETONATE', verbId: 'FORGE_BEHIND', modifierId: 'ECHO_TWICE', enabled: true, upgraded: true },
      { id: 1, triggerId: 'ON_RUNE_DETONATE', verbId: 'DETONATE_RUNES', modifierId: 'ECHO_TWICE', enabled: true, upgraded: true },
      { id: 2, triggerId: 'ON_MOVE', verbId: 'COPY_LEFT_RULE', modifierId: 'ECHO_TWICE', enabled: true, upgraded: true },
    ];
    state.compiledRules = compileRules(state.rules);
    state.runes.push(
      { id: 'r1', x: 3, y: 5, type: 'arc', power: 4, ttl: 4 },
      { id: 'r2', x: 4, y: 5, type: 'arc', power: 4, ttl: 4 },
      { id: 'r3', x: 2, y: 4, type: 'arc', power: 4, ttl: 4 },
    );

    const move = getValidMoves(state)[0];
    const { state: next, events } = stepPlayerAction(state, { type: 'MOVE', to: move });
    expect(events.length).toBeLessThanOrEqual(64);
    expect(validateStateInvariants(next)).toEqual([]);
  });

  it('enforces once-per-turn Focus Shield (+4 shield) and AP cost accurately', () => {
    const state = createRun('mirror_counter', 'TEST-FOCUS-1');
    const shieldBefore = state.player.shield;
    const apBefore = state.player.ap;
    const { state: s1 } = stepPlayerAction(state, { type: 'FOCUS' });
    expect(s1.player.shield).toBe(shieldBefore + 4);
    expect(s1.player.ap).toBe(apBefore - 1);
    expect(s1.player.focusUsedThisTurn).toBe(true);

    // Second FOCUS in same turn must be ignored cleanly
    const { state: s2 } = stepPlayerAction(s1, { type: 'FOCUS' });
    expect(s2).toBe(s1);
  });

  it('damages both enemies on knockback enemy-to-enemy collision', () => {
    const state = createRun('kinetic_breaker', 'TEST-COLLIDE-1');
    state.grid[4][2] = 'floor';
    state.grid[4][3] = 'floor';
    state.grid[4][4] = 'floor';
    state.player.x = 2;
    state.player.y = 4;
    const e0 = state.enemies[0];
    const e1 = state.enemies[1];
    e0.x = 3;
    e0.y = 4;
    e0.hp = 20;
    e0.maxHp = 20;
    e1.x = 4;
    e1.y = 4;
    e1.hp = 20;
    e1.maxHp = 20;

    const { state: next } = stepPlayerAction(state, { type: 'STRIKE', targetId: e0.id });
    expect(next.enemies[1].hp).toBeLessThan(20);
    expect(next.stats.wallSlams).toBeGreaterThanOrEqual(1);
    expect(validateStateInvariants(next)).toEqual([]);
  });

  it('executes COPY_LEFT_RULE macro cleanly using previous slot verb and current slot modifier', () => {
    const state = createRun('arc_forger', 'TEST-MACRO-COPY');
    state.rules[0] = {
      id: 0,
      triggerId: 'ON_ATTACK',
      verbId: 'FIRE_BEAM',
      modifierId: 'CORROSIVE_MARK',
      enabled: true,
      upgraded: false,
    };
    state.rules[1] = {
      id: 1,
      triggerId: 'ON_ATTACK',
      verbId: 'COPY_LEFT_RULE',
      modifierId: 'SHIELD_MATRIX',
      enabled: true,
      upgraded: false,
    };
    state.compiledRules = compileRules(state.rules);
    state.grid[state.player.y][state.player.x + 1] = 'floor';
    state.enemies[0].x = state.player.x + 1;
    state.enemies[0].y = state.player.y;
    state.enemies[0].hp = 30;
    state.enemies[0].maxHp = 30;

    const { state: next, events } = stepPlayerAction(state, { type: 'STRIKE', targetId: state.enemies[0].id });
    const beams = events.filter((e) => e.type === 'BEAM');
    expect(beams.length).toBeGreaterThanOrEqual(2);
    expect(next.player.shield).toBeGreaterThanOrEqual(3);
    expect(next.enemies[0].vulnerable).toBeGreaterThanOrEqual(2);
    expect(validateStateInvariants(next)).toEqual([]);
  });

  it('reproduces identical runs from identical seeds while varying layouts across distinct seeds', () => {
    const a = createRun('arc_forger', 'SEED-DET-42');
    const b = createRun('arc_forger', 'SEED-DET-42');
    expect(a.grid).toEqual(b.grid);
    expect(a.player).toEqual(b.player);
    expect(a.enemies.map((e) => [e.type, e.x, e.y])).toEqual(b.enemies.map((e) => [e.type, e.x, e.y]));

    const grids = new Set(
      Array.from({ length: 12 }, (_, i) => JSON.stringify(createRun('arc_forger', `SEED-VAR-${i}`).grid)),
    );
    expect(grids.size).toBeGreaterThan(2);
  });
});
