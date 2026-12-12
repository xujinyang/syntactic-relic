export const GRID_SIZE = 8;
export const TOTAL_FLOORS = 6;
export const MAX_CHAIN_DEPTH = 16;
export const MAX_EVENTS_PER_ACTION = 64;
export const BASE_PLAYER_AP = 2;
export const BASE_MOVE_RANGE = 2;
export const BASE_STRIKE_RANGE = 2;
export const BASE_STRIKE_DAMAGE = 3;

export interface Coord {
  x: number;
  y: number;
}

export interface Direction {
  dx: number;
  dy: number;
}

export type TileType = 'floor' | 'wall' | 'void' | 'magma' | 'conduit';

export type RuneType = 'arc' | 'frost' | 'ember' | 'gravity';

export interface RuneEntity {
  id: string;
  x: number;
  y: number;
  type: RuneType;
  power: number;
  ttl: number;
}

export type TokenKind = 'trigger' | 'verb' | 'modifier';

export type TriggerId =
  | 'ON_MOVE'
  | 'ON_HIT'
  | 'ON_ATTACK'
  | 'ON_WALL_SLAM'
  | 'ON_KILL'
  | 'ON_RUNE_STEP'
  | 'ON_RUNE_DETONATE'
  | 'ON_SHIELD_BLOCK'
  | 'ON_TURN_END'
  | 'ON_LOW_HP';

export type VerbId =
  | 'FORGE_BEHIND'
  | 'REVERSE_REFLECT'
  | 'FIRE_BEAM'
  | 'KNOCKBACK_WAVE'
  | 'DETONATE_RUNES'
  | 'PULL_VORTEX'
  | 'CHARGE_SHIELD'
  | 'CHAIN_ZAP'
  | 'TELEPORT_SWAP'
  | 'BROADCAST_ALL'
  | 'COPY_LEFT_RULE'
  | 'SIPHON_CORE';

export type ModifierId =
  | 'ARC_RUNE'
  | 'DOUBLE_PIERCE_BEAM'
  | 'CROSS_NOVA'
  | 'FROST_PULSE'
  | 'MAGMA_TRAP'
  | 'GRAVITY_COLLAPSE'
  | 'SHIELD_MATRIX'
  | 'KINETIC_HAMMER'
  | 'OVERLOAD_PLASMA'
  | 'VAMPIRIC_RAY'
  | 'PRISM_SPLIT'
  | 'ECHO_TWICE'
  | 'AP_SURGE'
  | 'CORROSIVE_MARK';

export type AnyTokenId = TriggerId | VerbId | ModifierId;

export interface TokenDef {
  id: AnyTokenId;
  kind: TokenKind;
  name: string;
  shortName: string;
  code: string;
  description: string;
  power: number;
  rarity: 'common' | 'rare' | 'epic';
  accent: string;
}

export type RelicId =
  | 'AST_CACHE'
  | 'RESONANCE_COIL'
  | 'KINETIC_BOOTS'
  | 'OBSIDIAN_PLATING'
  | 'PRISM_LENS'
  | 'VOID_ANCHOR'
  | 'THERMAL_SINK'
  | 'RECURSION_CAPACITOR'
  | 'ARC_CAPACITOR'
  | 'ENTROPY_SIPHON'
  | 'OVERCLOCK_CORE'
  | 'MIRROR_PRISM';

export interface RelicDef {
  id: RelicId;
  name: string;
  shortTag: string;
  description: string;
  rarity: 'common' | 'rare' | 'epic';
}

export type ArchetypeId = 'arc_forger' | 'mirror_counter' | 'kinetic_breaker';

export interface RuleSlot {
  id: number;
  triggerId: TriggerId;
  verbId: VerbId;
  modifierId: ModifierId;
  enabled: boolean;
  upgraded: boolean;
}

export interface CompiledRuleAST {
  slotIndex: number;
  trigger: TokenDef;
  verb: TokenDef;
  modifier: TokenDef;
  enabled: boolean;
  upgraded: boolean;
  valid: boolean;
  synergyTag: string | null;
  synergyMultiplier: number;
  formula: string;
  explanation: string;
  warnings: string[];
}

export interface ArchetypeDef {
  id: ArchetypeId;
  name: string;
  subtitle: string;
  description: string;
  accent: string;
  maxHp: number;
  startingRules: RuleSlot[];
  startingInventory: AnyTokenId[];
  startingRelics: RelicId[];
}

export type EnemyType =
  | 'stalker'
  | 'prism'
  | 'sentinel'
  | 'weaver'
  | 'elite_twins'
  | 'elite_conduit'
  | 'boss_axiom';

export type IntentType = 'melee' | 'beam' | 'cross' | 'summon' | 'shield_ally' | 'boss_nova';

export interface EnemyIntent {
  type: IntentType;
  targetTiles: Coord[];
  damage: number;
  knockback: number;
  direction?: Direction;
  label: string;
}

export interface EnemyState {
  id: string;
  type: EnemyType;
  name: string;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  shield: number;
  armor: number;
  moveRange: number;
  baseDamage: number;
  isElite: boolean;
  isBoss: boolean;
  bossPhase: number;
  frozen: number;
  burn: number;
  vulnerable: number;
  intent: EnemyIntent;
  facing: Direction;
}

export interface PlayerState {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  facing: Direction;
  hp: number;
  maxHp: number;
  shield: number;
  ap: number;
  maxAp: number;
  focusUsedThisTurn: boolean;
  apSurgeUsedThisTurn: boolean;
  astCacheUsedThisTurn: boolean;
  moveArcUsedThisTurn: boolean;
}

export type RewardKind = 'token' | 'relic' | 'upgrade_slot' | 'repair';

export interface RewardOption {
  id: string;
  kind: RewardKind;
  title: string;
  subtitle: string;
  description: string;
  tokenId?: AnyTokenId;
  relicId?: RelicId;
  slotIndex?: number;
  healAmount?: number;
  maxHpBonus?: number;
}

export type GamePhase = 'battle' | 'reward' | 'victory' | 'defeat';

export type GameEvent =
  | { type: 'MOVE'; actor: 'player' | string; from: Coord; to: Coord }
  | { type: 'ATTACK'; from: Coord; to: Coord; targetId: string; damage: number }
  | { type: 'RULE_TRIGGER'; slotIndex: number; triggerId: TriggerId; verbId: VerbId; modifierId: ModifierId; formula: string; chainDepth: number }
  | { type: 'DAMAGE'; targetId: 'player' | string; pos: Coord; amount: number; blocked: number; source: string; isCrit?: boolean }
  | { type: 'HEAL'; targetId: 'player'; pos: Coord; amount: number; source: string }
  | { type: 'SHIELD'; targetId: 'player' | string; pos: Coord; amount: number; source: string }
  | { type: 'KNOCKBACK'; targetId: 'player' | string; from: Coord; to: Coord; slammedWall: boolean; hitVoid: boolean }
  | { type: 'WALL_SLAM'; targetId: 'player' | string; pos: Coord; damage: number }
  | { type: 'VOID_FALL'; targetId: string; pos: Coord; damage: number; instantKill: boolean }
  | { type: 'RUNE_FORGE'; rune: RuneEntity }
  | { type: 'RUNE_DETONATE'; pos: Coord; runeType: RuneType; damage: number }
  | { type: 'BEAM'; from: Coord; to: Coord; tiles: Coord[]; color: string; reflected?: boolean }
  | { type: 'ARC_LIGHTNING'; points: Coord[]; color: string }
  | { type: 'SHOCKWAVE'; center: Coord; tiles: Coord[]; color: string }
  | { type: 'STATUS_APPLY'; targetId: string; pos: Coord; status: 'frozen' | 'burn' | 'vulnerable'; value: number }
  | { type: 'ENEMY_DEATH'; enemyId: string; enemyType: EnemyType; pos: Coord; name: string }
  | { type: 'ENEMY_SPAWN'; enemyId: string; pos: Coord; name: string }
  | { type: 'BOSS_PHASE'; enemyId: string; phase: number; pos: Coord; text: string }
  | { type: 'TURN_START'; turn: number; ap: number }
  | { type: 'FLOOR_CLEAR'; floor: number; scoreGain: number }
  | { type: 'GAME_OVER'; floor: number; score: number }
  | { type: 'VICTORY'; floor: number; score: number };

export interface RunStats {
  totalTurns: number;
  enemiesDefeated: number;
  rulesTriggered: number;
  maxChainInAction: number;
  damageDealt: number;
  damageBlocked: number;
  wallSlams: number;
  runesForged: number;
  score: number;
  triggerCounts: Partial<Record<TriggerId, number>>;
}

export interface GameSnapshot {
  player: PlayerState;
  enemies: EnemyState[];
  runes: RuneEntity[];
  rules: RuleSlot[];
  inventory: AnyTokenId[];
  turn: number;
  rngState: number;
  nextEntitySeq: number;
  stats: RunStats;
  combatLog: string[];
}

export interface GameState {
  seed: string;
  rngState: number;
  archetypeId: ArchetypeId;
  floor: number;
  floorName: string;
  floorSubtitle: string;
  turn: number;
  phase: GamePhase;
  grid: TileType[][];
  player: PlayerState;
  enemies: EnemyState[];
  runes: RuneEntity[];
  rules: RuleSlot[];
  compiledRules: CompiledRuleAST[];
  inventory: AnyTokenId[];
  relics: RelicId[];
  rewards: RewardOption[];
  nextEntitySeq: number;
  stats: RunStats;
  combatLog: string[];
  undoStack: GameSnapshot[];
  actionEventsLast: GameEvent[];
}

export type PlayerAction =
  | { type: 'MOVE'; to: Coord }
  | { type: 'STRIKE'; targetId: string }
  | { type: 'FOCUS' }
  | { type: 'END_TURN' };

export interface ActionPreview {
  valid: boolean;
  apCost: number;
  affectedTiles: Coord[];
  damageByTarget: Record<string, number>;
  killedIds: string[];
  knockbackMoves: Array<{ targetId: string; from: Coord; to: Coord; slammedWall: boolean; hitVoid: boolean }>;
  forgedRunes: Coord[];
  triggeredSlots: number[];
  playerShieldDelta: number;
  playerHpDelta: number;
  totalDamage: number;
  chainCount: number;
  events: GameEvent[];
}
