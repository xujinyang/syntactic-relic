import { MODIFIERS, TRIGGERS, VERBS } from './catalog.ts';
import type { CompiledRuleAST, RuleSlot } from './types.ts';

interface SynergyRule {
  name: string;
  multiplier: number;
  matches: (slot: RuleSlot) => boolean;
}

const SYNERGIES: SynergyRule[] = [
  {
    name: '⚡ 闪电轨道连携',
    multiplier: 1.25,
    matches: (s) => s.triggerId === 'ON_MOVE' && s.verbId === 'FORGE_BEHIND' && s.modifierId === 'ARC_RUNE',
  },
  {
    name: '🪞 镜面双穿反制',
    multiplier: 1.3,
    matches: (s) =>
      (s.triggerId === 'ON_HIT' || s.triggerId === 'ON_SHIELD_BLOCK') &&
      s.verbId === 'REVERSE_REFLECT' &&
      s.modifierId === 'DOUBLE_PIERCE_BEAM',
  },
  {
    name: '💥 动能破壁连携',
    multiplier: 1.25,
    matches: (s) =>
      (s.triggerId === 'ON_ATTACK' && s.verbId === 'KNOCKBACK_WAVE' && s.modifierId === 'KINETIC_HAMMER') ||
      (s.triggerId === 'ON_WALL_SLAM' && s.verbId === 'DETONATE_RUNES' && s.modifierId === 'CROSS_NOVA'),
  },
  {
    name: '🔥 符文引爆共振',
    multiplier: 1.25,
    matches: (s) =>
      (s.triggerId === 'ON_RUNE_STEP' || s.triggerId === 'ON_RUNE_DETONATE') &&
      (s.verbId === 'DETONATE_RUNES' || s.verbId === 'CHAIN_ZAP'),
  },
  {
    name: '🛡 铁壁回响矩阵',
    multiplier: 1.2,
    matches: (s) =>
      s.triggerId === 'ON_SHIELD_BLOCK' &&
      (s.verbId === 'CHARGE_SHIELD' || s.modifierId === 'SHIELD_MATRIX'),
  },
  {
    name: '🌀 死神收割宏',
    multiplier: 1.25,
    matches: (s) => s.triggerId === 'ON_KILL' && (s.verbId === 'BROADCAST_ALL' || s.verbId === 'CHAIN_ZAP' || s.verbId === 'PULL_VORTEX'),
  },
  {
    name: '🧬 元语法递归宏',
    multiplier: 1.2,
    matches: (s) => s.verbId === 'COPY_LEFT_RULE',
  },
  {
    name: '🩸 逆境超频回生',
    multiplier: 1.3,
    matches: (s) => s.triggerId === 'ON_LOW_HP' && (s.verbId === 'SIPHON_CORE' || s.modifierId === 'VAMPIRIC_RAY'),
  },
];

export function compileRuleSlot(slot: RuleSlot, slotIndex: number, allSlots: readonly RuleSlot[]): CompiledRuleAST {
  const trigger = TRIGGERS[slot.triggerId];
  const verb = VERBS[slot.verbId];
  const modifier = MODIFIERS[slot.modifierId];
  const warnings: string[] = [];

  let valid = true;
  if (!trigger || !verb || !modifier) {
    valid = false;
    warnings.push('存在未知词元 ID，跳过编译');
  }

  if (slot.verbId === 'COPY_LEFT_RULE') {
    if (slotIndex === 0) {
      warnings.push('位于 1 号槽位，无上游规则可复写，将降级为默认穿透射束');
    } else if (allSlots[slotIndex - 1]?.verbId === 'COPY_LEFT_RULE') {
      warnings.push('连续复写宏已由编译器截断，防无限递归');
    }
  }

  let synergyTag: string | null = null;
  let synergyMultiplier = 1.0;
  for (const syn of SYNERGIES) {
    if (syn.matches(slot)) {
      synergyTag = syn.name;
      synergyMultiplier = syn.multiplier;
      break;
    }
  }

  if (slot.upgraded) {
    synergyMultiplier = Number((synergyMultiplier * 1.25).toFixed(2));
  }

  const upgradeSuffix = slot.upgraded ? ' ★OVERCLOCK' : '';
  const formula = `${trigger.code} => ${verb.code}(${modifier.code})${upgradeSuffix}`;
  const explanation = `[${trigger.name}] → [${verb.name}] → [${modifier.name}]${synergyTag ? ` · ${synergyTag}` : ''}`;

  return {
    slotIndex,
    trigger,
    verb,
    modifier,
    enabled: slot.enabled,
    upgraded: slot.upgraded,
    valid,
    synergyTag,
    synergyMultiplier,
    formula,
    explanation,
    warnings,
  };
}

export function compileRules(slots: readonly RuleSlot[]): CompiledRuleAST[] {
  return slots.map((slot, idx) => compileRuleSlot(slot, idx, slots));
}
