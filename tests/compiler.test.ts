import { describe, expect, it } from 'vitest';
import {
  ALL_TOKEN_LIST,
  ARCHETYPE_LIST,
  FLOOR_BLUEPRINTS,
  GRID_SIZE,
  MODIFIER_LIST,
  RELIC_LIST,
  RuleSlot,
  SeededRNG,
  TRIGGER_LIST,
  VERB_LIST,
  compileRuleSlot,
  compileRules,
  getDailySeed,
} from '../src/engine/index.ts';

describe('Catalog & Deterministic PRNG', () => {
  it('contains exactly 36 distinct tokens (10 triggers + 12 verbs + 14 modifiers) and 12 relics', () => {
    expect(TRIGGER_LIST).toHaveLength(10);
    expect(VERB_LIST).toHaveLength(12);
    expect(MODIFIER_LIST).toHaveLength(14);
    expect(ALL_TOKEN_LIST).toHaveLength(36);
    expect(RELIC_LIST).toHaveLength(12);
    expect(ARCHETYPE_LIST).toHaveLength(3);
  });

  it('defines 6 complete 8x8 floor blueprints including elites and final Boss', () => {
    expect(FLOOR_BLUEPRINTS).toHaveLength(6);
    for (const bp of FLOOR_BLUEPRINTS) {
      expect(bp.layout).toHaveLength(GRID_SIZE);
      for (const row of bp.layout) {
        expect(row).toHaveLength(GRID_SIZE);
      }
      expect(bp.spawns.length).toBeGreaterThanOrEqual(3);
    }
    expect(FLOOR_BLUEPRINTS.filter((f) => f.isElite).length).toBeGreaterThanOrEqual(2);
    expect(FLOOR_BLUEPRINTS[5].isBoss).toBe(true);
    expect(FLOOR_BLUEPRINTS[5].spawns.some((s) => s.type === 'boss_axiom')).toBe(true);
  });

  it('produces identical sequences from identical seeds', () => {
    const a = new SeededRNG('YCMA-2026-SEED');
    const b = new SeededRNG('YCMA-2026-SEED');
    const seqA = Array.from({ length: 20 }, () => a.int(0, 1000));
    const seqB = Array.from({ length: 20 }, () => b.int(0, 1000));
    expect(seqA).toEqual(seqB);
    expect(getDailySeed(new Date('2026-12-12T00:00:00Z'))).toBe('YCMA-20261212');
  });
});

describe('Syntax Rule AST Compiler', () => {
  it('compiles showcase rule [每当移动] -> [在身后铸造] -> [连锁电弧符文] with lightning synergy', () => {
    const slot: RuleSlot = {
      id: 0,
      triggerId: 'ON_MOVE',
      verbId: 'FORGE_BEHIND',
      modifierId: 'ARC_RUNE',
      enabled: true,
      upgraded: false,
    };
    const ast = compileRuleSlot(slot, 0, [slot]);
    expect(ast.valid).toBe(true);
    expect(ast.formula).toBe('ON(MOVE) => FORGE_BEHIND(ARC_RUNE)');
    expect(ast.synergyTag).toContain('闪电轨道');
    expect(ast.synergyMultiplier).toBeGreaterThan(1.2);
  });

  it('compiles showcase rule [受击时] -> [逆转方向并反弹] -> [双倍穿透射束] with mirror synergy', () => {
    const slot: RuleSlot = {
      id: 0,
      triggerId: 'ON_HIT',
      verbId: 'REVERSE_REFLECT',
      modifierId: 'DOUBLE_PIERCE_BEAM',
      enabled: true,
      upgraded: false,
    };
    const ast = compileRuleSlot(slot, 0, [slot]);
    expect(ast.valid).toBe(true);
    expect(ast.formula).toBe('ON(HIT) => REVERSE_REFLECT(PIERCE_X2)');
    expect(ast.synergyTag).toContain('镜面双穿');
    expect(ast.synergyMultiplier).toBe(1.3);
  });

  it('applies 1.25x overclock multiplier when rule slot is upgraded', () => {
    const base: RuleSlot = {
      id: 0,
      triggerId: 'ON_ATTACK',
      verbId: 'FIRE_BEAM',
      modifierId: 'OVERLOAD_PLASMA',
      enabled: true,
      upgraded: false,
    };
    const upg: RuleSlot = { ...base, upgraded: true };
    const astBase = compileRuleSlot(base, 0, [base]);
    const astUpg = compileRuleSlot(upg, 0, [upg]);
    expect(astUpg.synergyMultiplier).toBeGreaterThan(astBase.synergyMultiplier);
    expect(astUpg.formula).toContain('OVERCLOCK');
  });

  it('emits warning when COPY_LEFT_RULE is in slot 0 or chained consecutively', () => {
    const slots: RuleSlot[] = [
      { id: 0, triggerId: 'ON_MOVE', verbId: 'COPY_LEFT_RULE', modifierId: 'ARC_RUNE', enabled: true, upgraded: false },
      { id: 1, triggerId: 'ON_ATTACK', verbId: 'COPY_LEFT_RULE', modifierId: 'CROSS_NOVA', enabled: true, upgraded: false },
    ];
    const compiled = compileRules(slots);
    expect(compiled[0].warnings.length).toBeGreaterThan(0);
    expect(compiled[1].warnings.length).toBeGreaterThan(0);
  });
});
