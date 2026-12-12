import './styles.css';
import { SoundSynth } from './audio/synth.ts';
import {
  ALL_TOKENS,
  ALL_TOKEN_LIST,
  ARCHETYPE_LIST,
  ActionPreview,
  AnyTokenId,
  ArchetypeId,
  Coord,
  ENEMY_TEMPLATES,
  GameEvent,
  GameState,
  PlayerAction,
  RELICS,
  RELIC_LIST,
  TOTAL_FLOORS,
  TokenKind,
  createRun,
  getDailySeed,
  getValidMoves,
  getValidStrikeTargets,
  pickReward,
  previewPlayerAction,
  stepPlayerAction,
  swapRuleToken,
  toggleRuleSlot,
  undoLastAction,
} from './engine/index.ts';
import { BoardRenderer } from './render/canvasRenderer.ts';

interface SwapSelection {
  slotIndex: number;
  kind: TokenKind;
}

const STORAGE_BEST_KEY = 'ycma_syntactic_relic_best_v1';

class GameApp {
  private state: GameState;
  private renderer: BoardRenderer;
  private synth: SoundSynth;
  private selectedArchetype: ArchetypeId = 'arc_forger';
  private swapSelection: SwapSelection | null = null;
  private previewTriggeredSlots = new Set<number>();
  private recentlyFiredSlots = new Set<number>();
  private tutorialStep = 1; // 1..3, 0 = completed/hidden
  private codexTab: 'tokens' | 'relics' | 'enemies' | 'combos' = 'tokens';
  private lastFrameMs = 0;

  // DOM refs
  private canvas: HTMLCanvasElement;
  private elFloor = document.getElementById('hud-floor')!;
  private elHp = document.getElementById('hud-hp')!;
  private elShield = document.getElementById('hud-shield')!;
  private elAp = document.getElementById('hud-ap')!;
  private elTurn = document.getElementById('hud-turn')!;
  private elScore = document.getElementById('hud-score')!;
  private elSeedBtn = document.getElementById('btn-seed')!;
  private elRuleSlots = document.getElementById('rule-slots')!;
  private elInventory = document.getElementById('token-inventory')!;
  private elInvLabel = document.getElementById('inv-filter-label')!;
  private elSwapHint = document.getElementById('swap-hint')!;
  private elRelicBar = document.getElementById('relic-bar')!;
  private elRelicCount = document.getElementById('relic-count')!;
  private elCombatLog = document.getElementById('combat-log')!;
  private elPreviewStrip = document.getElementById('preview-strip')!;
  private elBtnFocus = document.getElementById('btn-focus') as HTMLButtonElement;
  private elBtnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
  private elBtnEndTurn = document.getElementById('btn-end-turn') as HTMLButtonElement;
  private elBtnMute = document.getElementById('btn-mute')!;

  private elTutorialBanner = document.getElementById('tutorial-banner')!;
  private elTutorialBadge = document.getElementById('tutorial-step-badge')!;
  private elTutorialText = document.getElementById('tutorial-text')!;

  private elModalTitle = document.getElementById('modal-title')!;
  private elArchetypeGrid = document.getElementById('archetype-grid')!;
  private elInputSeed = document.getElementById('input-seed') as HTMLInputElement;

  private elModalReward = document.getElementById('modal-reward')!;
  private elRewardTitle = document.getElementById('reward-title')!;
  private elRewardGrid = document.getElementById('reward-grid')!;

  private elModalCodex = document.getElementById('modal-codex')!;
  private elCodexBody = document.getElementById('codex-body')!;

  private elModalResult = document.getElementById('modal-result')!;
  private elResultHeader = document.getElementById('result-header')!;
  private elResultStats = document.getElementById('result-stats')!;

  constructor() {
    this.canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.renderer = new BoardRenderer(this.canvas);
    this.synth = new SoundSynth();
    this.state = createRun(this.selectedArchetype, getDailySeed());

    this.elInputSeed.value = getDailySeed();
    this.renderArchetypeCards();
    this.bindEvents();
    this.syncRendererHints();
    this.renderAllUi();
    this.exposeDebugHook();
    this.startLoop();
  }

  private startLoop(): void {
    const tick = (ts: number) => {
      const dt = this.lastFrameMs === 0 ? 16 : ts - this.lastFrameMs;
      this.lastFrameMs = ts;
      this.renderer.render(this.state, dt);
      window.requestAnimationFrame(tick);
    };
    window.requestAnimationFrame(tick);
  }

  private exposeDebugHook(): void {
    const self = this;
    (window as unknown as Record<string, unknown>).__YCMA_DEBUG__ = {
      getStateSummary: () => ({
        phase: self.state.phase,
        floor: self.state.floor,
        turn: self.state.turn,
        seed: self.state.seed,
        archetypeId: self.state.archetypeId,
        player: {
          x: self.state.player.x,
          y: self.state.player.y,
          hp: self.state.player.hp,
          maxHp: self.state.player.maxHp,
          shield: self.state.player.shield,
          ap: self.state.player.ap,
        },
        livingEnemies: self.state.enemies
          .filter((e) => e.hp > 0)
          .map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, hp: e.hp, shield: e.shield })),
        runesCount: self.state.runes.length,
        rulesCount: self.state.rules.length,
        compiledFormulas: self.state.compiledRules.map((r) => r.formula),
        stats: self.state.stats,
        validMoves: getValidMoves(self.state),
        validStrikes: getValidStrikeTargets(self.state).map((e) => ({ id: e.id, x: e.x, y: e.y })),
        tutorialStep: self.tutorialStep,
      }),
      getTileScreenCenter: (gx: number, gy: number) => {
        const rect = self.canvas.getBoundingClientRect();
        const cssSize = Math.min(rect.width, rect.height);
        const pad = Math.round(cssSize * 0.055);
        const cell = (cssSize - pad * 2) / 8;
        return {
          x: rect.left + pad + (gx + 0.5) * cell,
          y: rect.top + pad + (gy + 0.5) * cell,
        };
      },
    };
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.renderer.resize());

    // Canvas mouse hover & click
    this.canvas.addEventListener('mousemove', (e) => {
      const tile = this.renderer.screenToTile(e.clientX, e.clientY);
      this.handleTileHover(tile);
    });
    this.canvas.addEventListener('mouseleave', () => {
      this.handleTileHover(null);
    });
    this.canvas.addEventListener('click', (e) => {
      this.synth.unlock();
      this.synth.startAmbient();
      const tile = this.renderer.screenToTile(e.clientX, e.clientY);
      if (tile) this.handleTileClick(tile);
    });

    // Action buttons
    this.elBtnFocus.addEventListener('click', () => {
      this.synth.unlock();
      this.executeAction({ type: 'FOCUS' });
    });
    this.elBtnUndo.addEventListener('click', () => {
      this.synth.playClick();
      this.state = undoLastAction(this.state);
      this.renderer.activePreview = null;
      this.syncRendererHints();
      this.renderAllUi();
    });
    this.elBtnEndTurn.addEventListener('click', () => {
      this.synth.unlock();
      this.executeAction({ type: 'END_TURN' });
    });

    // Topbar buttons
    this.elSeedBtn.addEventListener('click', () => {
      this.synth.playClick();
      navigator.clipboard?.writeText(this.state.seed).catch(() => {});
      this.elSeedBtn.textContent = `已复制 ${this.state.seed}`;
      setTimeout(() => {
        this.elSeedBtn.textContent = `SEED: ${this.state.seed}`;
      }, 1200);
    });

    document.getElementById('btn-codex')!.addEventListener('click', () => {
      this.synth.playClick();
      this.openCodex();
    });
    document.getElementById('btn-close-codex')!.addEventListener('click', () => {
      this.synth.playClick();
      this.elModalCodex.classList.add('hidden');
    });
    document.getElementById('codex-tabs')!.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-tab]') as HTMLButtonElement | null;
      if (!btn) return;
      this.synth.playClick();
      this.codexTab = btn.dataset.tab as typeof this.codexTab;
      document.querySelectorAll('#codex-tabs .tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      this.renderCodexBody();
    });

    document.getElementById('btn-guide')!.addEventListener('click', () => {
      this.synth.playClick();
      this.tutorialStep = 1;
      this.syncRendererHints();
      this.renderTutorialBanner();
    });
    document.getElementById('btn-skip-tutorial')!.addEventListener('click', () => {
      this.synth.playClick();
      this.tutorialStep = 0;
      this.syncRendererHints();
      this.renderTutorialBanner();
    });

    this.elBtnMute.addEventListener('click', () => {
      const muted = this.synth.toggleMute();
      this.elBtnMute.textContent = muted ? '🔇' : '🔊';
    });

    document.getElementById('btn-restart')!.addEventListener('click', () => {
      this.synth.playClick();
      this.elModalResult.classList.add('hidden');
      this.elModalReward.classList.add('hidden');
      this.elModalTitle.classList.remove('hidden');
    });

    // Title modal buttons
    document.getElementById('btn-daily-seed')!.addEventListener('click', () => {
      this.synth.playClick();
      this.elInputSeed.value = getDailySeed();
    });
    document.getElementById('btn-rand-seed')!.addEventListener('click', () => {
      this.synth.playClick();
      const rand = Math.floor(100000 + Math.random() * 899999);
      this.elInputSeed.value = `RELIC-${rand}`;
    });
    document.getElementById('btn-start-run')!.addEventListener('click', () => {
      this.synth.unlock();
      this.synth.playCompileSwap();
      this.synth.startAmbient();
      const seed = this.elInputSeed.value.trim() || getDailySeed();
      this.startNewRun(this.selectedArchetype, seed);
    });

    // Result modal buttons
    document.getElementById('btn-retry-same')!.addEventListener('click', () => {
      this.synth.playCompileSwap();
      const rand = Math.floor(100000 + Math.random() * 899999);
      this.startNewRun(this.selectedArchetype, `RELIC-${rand}`);
    });
    document.getElementById('btn-back-title')!.addEventListener('click', () => {
      this.synth.playClick();
      this.elModalResult.classList.add('hidden');
      this.elModalTitle.classList.remove('hidden');
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (!this.elModalTitle.classList.contains('hidden')) return;
      if (!this.elModalCodex.classList.contains('hidden')) {
        if (e.key === 'Escape' || e.key.toLowerCase() === 'c') {
          this.elModalCodex.classList.add('hidden');
        }
        return;
      }
      if (e.key === ' ' || e.key.toLowerCase() === 'e') {
        e.preventDefault();
        if (this.state.phase === 'battle') this.executeAction({ type: 'END_TURN' });
      } else if (e.key.toLowerCase() === 'f') {
        if (this.state.phase === 'battle') this.executeAction({ type: 'FOCUS' });
      } else if (e.key.toLowerCase() === 'z') {
        if (this.state.phase === 'battle' && this.state.undoStack.length > 0) {
          this.state = undoLastAction(this.state);
          this.syncRendererHints();
          this.renderAllUi();
        }
      } else if (e.key.toLowerCase() === 'c') {
        this.openCodex();
      } else if (e.key.toLowerCase() === 'm') {
        const muted = this.synth.toggleMute();
        this.elBtnMute.textContent = muted ? '🔇' : '🔊';
      }
    });
  }

  private renderArchetypeCards(): void {
    this.elArchetypeGrid.innerHTML = '';
    for (const arch of ARCHETYPE_LIST) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `arch-card ${arch.id === this.selectedArchetype ? 'selected' : ''}`;
      card.dataset.arch = arch.id;
      const r0 = arch.startingRules[0];
      const formulaText = `[${ALL_TOKENS[r0.triggerId].name}] → [${ALL_TOKENS[r0.verbId].name}] → [${ALL_TOKENS[r0.modifierId].name}]`;
      card.innerHTML = `
        <div class="arch-name" style="color:${arch.accent}">${arch.name}</div>
        <div class="arch-sub">${arch.subtitle} · HP ${arch.maxHp}</div>
        <div class="arch-formula">${formulaText}</div>
        <div class="arch-desc">${arch.description}</div>
      `;
      card.addEventListener('click', () => {
        this.synth.playClick();
        this.selectedArchetype = arch.id;
        this.renderArchetypeCards();
      });
      this.elArchetypeGrid.appendChild(card);
    }
  }

  private startNewRun(archetypeId: ArchetypeId, seed: string): void {
    this.state = createRun(archetypeId, seed);
    this.swapSelection = null;
    this.previewTriggeredSlots.clear();
    this.recentlyFiredSlots.clear();
    this.tutorialStep = 1;

    this.elModalTitle.classList.add('hidden');
    this.elModalReward.classList.add('hidden');
    this.elModalResult.classList.add('hidden');

    this.renderer.resize();
    this.syncRendererHints();
    this.renderAllUi();
  }

  private resolveTileAction(tile: Coord): PlayerAction | null {
    if (this.state.phase !== 'battle' || this.state.player.ap <= 0) return null;

    // Click self => Focus Shield
    if (tile.x === this.state.player.x && tile.y === this.state.player.y) {
      return this.state.player.focusUsedThisTurn ? null : { type: 'FOCUS' };
    }

    // Click valid strike enemy => Strike
    const strikeTarget = getValidStrikeTargets(this.state).find(
      (e) => e.x === tile.x && e.y === tile.y,
    );
    if (strikeTarget) {
      return { type: 'STRIKE', targetId: strikeTarget.id };
    }

    // Click valid move tile => Move
    const canMove = getValidMoves(this.state).some((m) => m.x === tile.x && m.y === tile.y);
    if (canMove) {
      return { type: 'MOVE', to: tile };
    }

    return null;
  }

  private handleTileHover(tile: Coord | null): void {
    this.renderer.hoveredTile = tile;
    if (!tile) {
      this.renderer.activePreview = null;
      this.previewTriggeredSlots.clear();
      this.updatePreviewStrip(null, null);
      this.updateRuleSlotHighlights();
      return;
    }

    const action = this.resolveTileAction(tile);
    if (action) {
      const preview = previewPlayerAction(this.state, action);
      this.renderer.activePreview = preview;
      this.previewTriggeredSlots = new Set(preview.triggeredSlots);
      this.updatePreviewStrip(action, preview);
    } else {
      this.renderer.activePreview = null;
      this.previewTriggeredSlots.clear();
      // Show enemy intent tooltip if hovering an enemy
      const enemy = this.state.enemies.find((e) => e.hp > 0 && e.x === tile.x && e.y === tile.y);
      if (enemy) {
        this.elPreviewStrip.textContent = `${enemy.name} (HP ${enemy.hp}/${enemy.maxHp}${enemy.armor ? ` · 护甲 ${enemy.armor}` : ''}) · 意图：${enemy.intent.label}`;
      } else {
        this.updatePreviewStrip(null, null);
      }
    }
    this.updateRuleSlotHighlights();
  }

  private updatePreviewStrip(action: PlayerAction | null, preview: ActionPreview | null): void {
    if (!action || !preview || !preview.valid) {
      this.elPreviewStrip.textContent =
        '悬停蓝色格查看位移与 AST 规则预览 · 悬停红框敌军查看斩击伤害与击退路径 · 点击自身凝盾';
      return;
    }

    const parts: string[] = [];
    if (action.type === 'MOVE') parts.push(`位移 (${action.to.x + 1},${action.to.y + 1}) [-1 AP]`);
    if (action.type === 'STRIKE') parts.push('脉冲斩击 [-1 AP]');
    if (action.type === 'FOCUS') parts.push('凝盾聚焦 [-1 AP]');

    if (preview.totalDamage > 0) parts.push(`预计总伤 ${preview.totalDamage}`);
    if (preview.killedIds.length > 0) parts.push(`☠ 斩杀 ×${preview.killedIds.length}`);
    if (preview.forgedRunes.length > 0) parts.push(`⚡ 铸造符文 ×${preview.forgedRunes.length}`);
    if (preview.playerShieldDelta > 0) parts.push(`🛡 +${preview.playerShieldDelta} 盾`);
    if (preview.triggeredSlots.length > 0) {
      parts.push(`触发规则 ${preview.triggeredSlots.map((i) => `#${i + 1}`).join(',')}`);
    }
    this.elPreviewStrip.textContent = parts.join('  |  ');
  }

  private handleTileClick(tile: Coord): void {
    const action = this.resolveTileAction(tile);
    if (!action) return;
    this.executeAction(action);
  }

  private executeAction(action: PlayerAction): void {
    if (this.state.phase !== 'battle') return;
    const { state: next, events } = stepPlayerAction(this.state, action);
    if (next === this.state) return;

    this.state = next;
    this.renderer.activePreview = null;
    this.previewTriggeredSlots.clear();

    this.renderer.ingestEvents(events);
    this.playAudioForEvents(events);

    // Flash triggered rule slots
    this.recentlyFiredSlots.clear();
    for (const ev of events) {
      if (ev.type === 'RULE_TRIGGER') {
        this.recentlyFiredSlots.add(ev.slotIndex);
      }
    }
    if (this.recentlyFiredSlots.size > 0) {
      setTimeout(() => {
        this.recentlyFiredSlots.clear();
        this.updateRuleSlotHighlights();
      }, 550);
    }

    // Advance 3-step onboarding organically
    if (this.tutorialStep === 1 && action.type === 'MOVE') {
      this.tutorialStep = 2;
    } else if (this.tutorialStep === 2 && (action.type === 'STRIKE' || action.type === 'FOCUS')) {
      this.tutorialStep = 3;
    } else if (this.tutorialStep === 3 && action.type === 'END_TURN') {
      this.tutorialStep = 0;
    }

    this.syncRendererHints();
    this.renderAllUi();
    this.checkPostActionModals();
  }

  private playAudioForEvents(events: readonly GameEvent[]): void {
    let hasRule = false;
    for (const ev of events) {
      switch (ev.type) {
        case 'MOVE':
          if (ev.actor === 'player') this.synth.playMove();
          break;
        case 'ATTACK':
          this.synth.playStrike();
          break;
        case 'RULE_TRIGGER':
          if (!hasRule || ev.chainDepth <= 4) {
            this.synth.playRuleTrigger(ev.chainDepth);
            hasRule = true;
          }
          break;
        case 'ARC_LIGHTNING':
          this.synth.playArc();
          break;
        case 'BEAM':
          this.synth.playBeam(Boolean(ev.reflected));
          break;
        case 'WALL_SLAM':
        case 'VOID_FALL':
          this.synth.playWallSlam();
          break;
        case 'SHIELD':
          if (ev.targetId === 'player') this.synth.playShield();
          break;
        case 'HEAL':
          this.synth.playHeal();
          break;
        case 'ENEMY_DEATH':
          this.synth.playEnemyDeath();
          break;
        case 'DAMAGE':
          if (ev.targetId === 'player') this.synth.playPlayerHit();
          break;
        case 'VICTORY':
          this.synth.playVictory();
          break;
        case 'GAME_OVER':
          this.synth.playDefeat();
          break;
        default:
          break;
      }
    }
  }

  private syncRendererHints(): void {
    this.renderer.validMoves = getValidMoves(this.state);
    this.renderer.validStrikeIds = new Set(getValidStrikeTargets(this.state).map((e) => e.id));

    // Tutorial spotlight tiles
    if (this.tutorialStep === 1 && this.state.phase === 'battle') {
      this.renderer.tutorialHighlightTiles = this.renderer.validMoves.slice(0, 3);
    } else if (this.tutorialStep === 2 && this.state.phase === 'battle') {
      const targets = getValidStrikeTargets(this.state);
      this.renderer.tutorialHighlightTiles =
        targets.length > 0
          ? [{ x: targets[0].x, y: targets[0].y }]
          : [{ x: this.state.player.x, y: this.state.player.y }];
    } else {
      this.renderer.tutorialHighlightTiles = [];
    }
  }

  private renderAllUi(): void {
    const s = this.state;
    this.elFloor.textContent = `${s.floorName} (${s.floor}/${TOTAL_FLOORS}) · ${s.floorSubtitle}`;
    this.elHp.textContent = `${s.player.hp} / ${s.player.maxHp}`;
    this.elShield.textContent = String(s.player.shield);
    this.elAp.textContent = `${s.player.ap} / ${s.player.maxAp}`;
    this.elTurn.textContent = String(s.turn);
    this.elScore.textContent = `${s.stats.score} · ×${s.stats.maxChainInAction}`;
    this.elSeedBtn.textContent = `SEED: ${s.seed}`;

    this.elBtnFocus.disabled = s.phase !== 'battle' || s.player.ap <= 0 || s.player.focusUsedThisTurn;
    this.elBtnUndo.disabled = s.phase !== 'battle' || s.undoStack.length === 0;
    this.elBtnEndTurn.disabled = s.phase !== 'battle';

    this.renderTutorialBanner();
    this.renderRuleSlots();
    this.renderInventory();
    this.renderRelics();
    this.renderCombatLog();
  }

  private renderTutorialBanner(): void {
    if (this.tutorialStep === 0 || this.state.phase !== 'battle') {
      this.elTutorialBanner.classList.add('hidden');
      return;
    }
    this.elTutorialBanner.classList.remove('hidden');
    this.elTutorialBadge.textContent = `新手引导 ${this.tutorialStep}/3`;
    if (this.tutorialStep === 1) {
      this.elTutorialText.innerHTML =
        '<strong>第 1 步（移动编译）</strong>：点击棋盘上的<strong>高亮蓝色格</strong>位移，避开红框预警并实时触发你的 1 号语法规则！';
    } else if (this.tutorialStep === 2) {
      this.elTutorialText.innerHTML =
        '<strong>第 2 步（斩击或凝盾）</strong>：点击橙框敌军发动【脉冲斩击】（附带击退与撞墙碎裂），或点击<strong>自身 / 按 F</strong> 凝盾反制！';
    } else {
      this.elTutorialText.innerHTML =
        '<strong>第 3 步（热改语法 & 结算）</strong>：点右侧任意词元可与库存热替换编译规则；随后点下方<strong>【结束回合】</strong>查看敌军行动与连携反击！';
    }
  }

  private renderRuleSlots(): void {
    this.elRuleSlots.innerHTML = '';
    for (const ast of this.state.compiledRules) {
      const slotEl = document.createElement('div');
      slotEl.className = `rule-slot ${!ast.enabled ? 'disabled' : ''}`;
      slotEl.dataset.slotIndex = String(ast.slotIndex);

      const isSel = (kind: TokenKind) =>
        this.swapSelection?.slotIndex === ast.slotIndex && this.swapSelection?.kind === kind;

      slotEl.innerHTML = `
        <div class="rule-slot-head">
          <div>
            <span class="slot-id">RULE #0${ast.slotIndex + 1}</span>
            ${ast.upgraded ? '<span class="overclock-badge">★OVERCLOCK ×1.25</span>' : ''}
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            ${ast.synergyTag ? `<span class="synergy-badge">${ast.synergyTag} ×${ast.synergyMultiplier}</span>` : ''}
            <button type="button" class="btn-tiny btn-toggle-slot">${ast.enabled ? '已启用' : '已停用'}</button>
          </div>
        </div>
        <div class="rule-pipeline">
          <button type="button" class="token-chip kind-trigger ${isSel('trigger') ? 'selected-slot' : ''}" data-kind="trigger" title="${ast.trigger.description}">
            <span class="chip-kind">主语 · TRIGGER</span>
            <span class="chip-name">${ast.trigger.name}</span>
          </button>
          <span class="pipe-arrow">→</span>
          <button type="button" class="token-chip kind-verb ${isSel('verb') ? 'selected-slot' : ''}" data-kind="verb" title="${ast.verb.description}">
            <span class="chip-kind">动词 · VERB</span>
            <span class="chip-name">${ast.verb.name}</span>
          </button>
          <span class="pipe-arrow">→</span>
          <button type="button" class="token-chip kind-modifier ${isSel('modifier') ? 'selected-slot' : ''}" data-kind="modifier" title="${ast.modifier.description}">
            <span class="chip-kind">宾语 · MOD</span>
            <span class="chip-name">${ast.modifier.name}</span>
          </button>
        </div>
        <div class="ast-code-line">AST: ${ast.formula}</div>
      `;

      slotEl.querySelector('.btn-toggle-slot')!.addEventListener('click', () => {
        this.synth.playClick();
        this.state = toggleRuleSlot(this.state, ast.slotIndex);
        this.renderRuleSlots();
      });

      slotEl.querySelectorAll<HTMLButtonElement>('.token-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.synth.playClick();
          const kind = btn.dataset.kind as TokenKind;
          if (
            this.swapSelection &&
            this.swapSelection.slotIndex === ast.slotIndex &&
            this.swapSelection.kind === kind
          ) {
            this.swapSelection = null;
          } else {
            this.swapSelection = { slotIndex: ast.slotIndex, kind };
          }
          this.renderRuleSlots();
          this.renderInventory();
        });
      });

      this.elRuleSlots.appendChild(slotEl);
    }
    this.updateRuleSlotHighlights();
  }

  private updateRuleSlotHighlights(): void {
    this.elRuleSlots.querySelectorAll<HTMLElement>('.rule-slot').forEach((el) => {
      const idx = Number(el.dataset.slotIndex);
      el.classList.toggle('preview-hit', this.previewTriggeredSlots.has(idx));
      el.classList.toggle('flash-fired', this.recentlyFiredSlots.has(idx));
    });
  }

  private renderInventory(): void {
    this.elInventory.innerHTML = '';
    if (this.swapSelection) {
      const label =
        this.swapSelection.kind === 'trigger'
          ? '主语/触发器'
          : this.swapSelection.kind === 'verb'
            ? '动词/行为'
            : '宾语/修饰';
      this.elSwapHint.textContent = `已选槽 #${this.swapSelection.slotIndex + 1} [${label}] → 点下方高亮芯片替换`;
      this.elInvLabel.textContent = `筛选匹配：${label}`;
    } else {
      this.elSwapHint.textContent = '点击上方任意槽位词元，再点下方库存芯片即可实时重编译';
      this.elInvLabel.textContent = `库存共 ${this.state.inventory.length} 枚芯片`;
    }

    if (this.state.inventory.length === 0) {
      this.elInventory.innerHTML = '<span class="panel-hint">暂无备用芯片，通关本层可抽取新词元</span>';
      return;
    }

    this.state.inventory.forEach((tid: AnyTokenId) => {
      const def = ALL_TOKENS[tid];
      if (!def) return;
      const matches = this.swapSelection && this.swapSelection.kind === def.kind;
      const dimmed = this.swapSelection && !matches;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `inv-chip kind-${def.kind} ${matches ? 'match-highlight' : ''} ${dimmed ? 'dimmed' : ''}`;
      btn.title = `${def.name} (${def.code})：${def.description}`;
      const tag = def.kind === 'trigger' ? '主' : def.kind === 'verb' ? '动' : '宾';
      btn.innerHTML = `<span class="inv-tag">${tag}</span><span>${def.name}</span>`;
      btn.addEventListener('click', () => {
        if (this.swapSelection && this.swapSelection.kind === def.kind) {
          this.synth.playCompileSwap();
          this.state = swapRuleToken(
            this.state,
            this.swapSelection.slotIndex,
            this.swapSelection.kind,
            tid,
          );
          this.swapSelection = null;
          if (this.tutorialStep === 3) {
            this.tutorialStep = 0;
          }
          this.syncRendererHints();
          this.renderAllUi();
        } else {
          // Convenience: auto-select slot 0 of matching kind if user clicked inventory first
          this.synth.playClick();
          this.swapSelection = { slotIndex: 0, kind: def.kind };
          this.renderRuleSlots();
          this.renderInventory();
        }
      });
      this.elInventory.appendChild(btn);
    });
  }

  private renderRelics(): void {
    this.elRelicCount.textContent = `${this.state.relics.length} 件`;
    this.elRelicBar.innerHTML = '';
    for (const rid of this.state.relics) {
      const def = RELICS[rid];
      if (!def) continue;
      const span = document.createElement('span');
      span.className = 'relic-pill';
      span.title = `${def.name}：${def.description}`;
      span.textContent = `✦ ${def.name} (${def.shortTag})`;
      this.elRelicBar.appendChild(span);
    }
  }

  private renderCombatLog(): void {
    this.elCombatLog.innerHTML = '';
    const recent = this.state.combatLog.slice(-14).reverse();
    for (const line of recent) {
      const div = document.createElement('div');
      div.className = `log-line ${
        line.includes('⚙') || line.includes('AST')
          ? 'log-ast'
          : line.includes('⚠') || line.includes('✖')
            ? 'log-warn'
            : line.includes('★') || line.includes('✦')
              ? 'log-gold'
              : ''
      }`;
      div.textContent = line;
      this.elCombatLog.appendChild(div);
    }
  }

  private checkPostActionModals(): void {
    if (this.state.phase === 'reward') {
      this.openRewardModal();
    } else if (this.state.phase === 'victory' || this.state.phase === 'defeat') {
      this.openResultModal();
    }
  }

  private openRewardModal(): void {
    this.elRewardTitle.textContent = `✦ 已清空第 ${this.state.floor} 层 · 三选一编译强化`;
    this.elRewardGrid.innerHTML = '';
    this.state.rewards.forEach((rw, idx) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'reward-card';
      card.innerHTML = `
        <div class="reward-tag">${rw.subtitle}</div>
        <div class="reward-name">${rw.title}</div>
        <div class="reward-desc">${rw.description}</div>
      `;
      card.addEventListener('click', () => {
        this.synth.playCompileSwap();
        this.state = pickReward(this.state, idx);
        this.elModalReward.classList.add('hidden');
        this.syncRendererHints();
        this.renderAllUi();
      });
      this.elRewardGrid.appendChild(card);
    });
    this.elModalReward.classList.remove('hidden');
  }

  private openResultModal(): void {
    const win = this.state.phase === 'victory';
    const prevBest = Number(localStorage.getItem(STORAGE_BEST_KEY) || '0');
    if (this.state.stats.score > prevBest) {
      try {
        localStorage.setItem(STORAGE_BEST_KEY, String(this.state.stats.score));
      } catch {
        // ignore storage errors
      }
    }
    const best = Math.max(prevBest, this.state.stats.score);

    this.elResultHeader.innerHTML = win
      ? `<h2 style="color:#06d6a0">★ 编译凯旋 · 通关全 ${TOTAL_FLOORS} 层！</h2><p style="color:#94a3b8">AXIOM-0 已被你的语法规则彻底解构 · 种子 ${this.state.seed}</p>`
      : `<h2 style="color:#f43f5e">✖ 核心崩解 · 止步第 ${this.state.floor} 层</h2><p style="color:#94a3b8">调整词元规则连携后再试 · 种子 ${this.state.seed}</p>`;

    const rows: Array<[string, string]> = [
      ['最终得分', String(this.state.stats.score)],
      ['历史最高分', String(best)],
      ['抵达层级', `${this.state.floor} / ${TOTAL_FLOORS}`],
      ['总回合数', String(this.state.stats.totalTurns)],
      ['AST 规则触发', `${this.state.stats.rulesTriggered} 次`],
      ['单步最高连携', `×${this.state.stats.maxChainInAction}`],
      ['击毁熵兽', `${this.state.stats.enemiesDefeated} 名`],
      ['撞墙/坠渊碎裂', `${this.state.stats.wallSlams} 次`],
    ];
    this.elResultStats.innerHTML = rows
      .map(([k, v]) => `<div class="result-stat-box"><span>${k}</span><strong>${v}</strong></div>`)
      .join('');
    this.elModalResult.classList.remove('hidden');
  }

  private openCodex(): void {
    this.renderCodexBody();
    this.elModalCodex.classList.remove('hidden');
  }

  private renderCodexBody(): void {
    this.elCodexBody.innerHTML = '';
    if (this.codexTab === 'tokens') {
      for (const t of ALL_TOKEN_LIST) {
        const kindLabel = t.kind === 'trigger' ? '主语' : t.kind === 'verb' ? '动词' : '宾语';
        const item = document.createElement('div');
        item.className = 'codex-item';
        item.innerHTML = `
          <div class="codex-item-head">
            <span style="color:${t.accent}">[${kindLabel}] ${t.name}</span>
            <span class="codex-code">${t.code}</span>
          </div>
          <div class="codex-desc">${t.description}</div>
        `;
        this.elCodexBody.appendChild(item);
      }
    } else if (this.codexTab === 'relics') {
      for (const r of RELIC_LIST) {
        const item = document.createElement('div');
        item.className = 'codex-item';
        item.innerHTML = `
          <div class="codex-item-head">
            <span style="color:#fde68a">✦ ${r.name}</span>
            <span class="codex-code">${r.shortTag}</span>
          </div>
          <div class="codex-desc">${r.description}</div>
        `;
        this.elCodexBody.appendChild(item);
      }
    } else if (this.codexTab === 'enemies') {
      for (const e of Object.values(ENEMY_TEMPLATES)) {
        const item = document.createElement('div');
        item.className = 'codex-item';
        item.innerHTML = `
          <div class="codex-item-head">
            <span style="color:${e.isBoss ? '#f59e0b' : e.isElite ? '#fb923c' : '#fda4af'}">${e.name}</span>
            <span class="codex-code">HP ${e.maxHp} · 伤 ${e.baseDamage}</span>
          </div>
          <div class="codex-desc">${e.description}</div>
        `;
        this.elCodexBody.appendChild(item);
      }
    } else {
      const recipes = [
        {
          name: '⚡ 闪电轨道流',
          code: 'ON(MOVE) → FORGE_BEHIND → ARC_RUNE',
          desc: '每次位移都在身后生成电弧符文并瞬间电击邻敌，搭配 [敌踩符文时 → 引爆符文 → 十字冲击] 形成自动雷区！',
        },
        {
          name: '🪞 镜面双穿反制流',
          code: 'ON(HIT) → REVERSE_REFLECT → DOUBLE_PIERCE_BEAM',
          desc: '站进棱镜狙击塔或 AXIOM-0 的激光预警线并按 F 凝盾，受击零伤格挡同时逆向轰出双倍穿透射束瞬间融化整列！',
        },
        {
          name: '💥 动能撞墙核爆流',
          code: 'ON(ATTACK) → KNOCKBACK → KINETIC_HAMMER + ON(SLAM) → DETONATE → CROSS_NOVA',
          desc: '一击将敌军狂推 3 格撞墙或直接推入紫色深渊秒杀，撞墙再触发二次十字裂隙爆破！',
        },
        {
          name: '🧬 元语法宏连携',
          code: '任意触发 → MACRO_COPY_PREV → ECHO_X2',
          desc: '使用【复写上槽语法】+【回声双重编译】在 2/3 号槽位把强力动词倍增回响执行，体验编译器的终极爆发！',
        },
      ];
      for (const rec of recipes) {
        const item = document.createElement('div');
        item.className = 'codex-item';
        item.innerHTML = `
          <div class="codex-item-head">
            <span style="color:#06d6a0">${rec.name}</span>
          </div>
          <div class="codex-code" style="margin-bottom:5px">${rec.code}</div>
          <div class="codex-desc">${rec.desc}</div>
        `;
        this.elCodexBody.appendChild(item);
      }
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new GameApp();
});
