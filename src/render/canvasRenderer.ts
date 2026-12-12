import {
  ActionPreview,
  Coord,
  EnemyState,
  GRID_SIZE,
  GameEvent,
  GameState,
  RuneEntity,
  TileType,
} from '../engine/index.ts';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

interface BeamFx {
  from: Coord;
  to: Coord;
  color: string;
  life: number;
  maxLife: number;
  width: number;
}

interface ArcFx {
  points: Coord[];
  color: string;
  life: number;
  maxLife: number;
}

interface RingFx {
  center: Coord;
  color: string;
  life: number;
  maxLife: number;
  maxRadius: number;
}

interface FloatText {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
}

interface VisualPos {
  x: number;
  y: number;
}

export class BoardRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 640;
  private height = 640;
  private pad = 34;
  private cellSize = 70;
  private boardX = 34;
  private boardY = 34;

  private particles: Particle[] = [];
  private beams: BeamFx[] = [];
  private arcs: ArcFx[] = [];
  private rings: RingFx[] = [];
  private floats: FloatText[] = [];
  private visualPos = new Map<string, VisualPos>();

  private shakeMag = 0;
  private hitStopMs = 0;
  private timeSec = 0;

  public hoveredTile: Coord | null = null;
  public activePreview: ActionPreview | null = null;
  public validMoves: Coord[] = [];
  public validStrikeIds = new Set<string>();
  public tutorialHighlightTiles: Coord[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Failed to acquire 2D canvas context');
    }
    this.ctx = context;
    this.resize();
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssSize = Math.max(360, Math.min(rect.width || 620, rect.height || 620));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = cssSize;
    this.height = cssSize;
    this.canvas.width = Math.round(cssSize * dpr);
    this.canvas.height = Math.round(cssSize * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.pad = Math.round(cssSize * 0.055);
    this.cellSize = (cssSize - this.pad * 2) / GRID_SIZE;
    this.boardX = this.pad;
    this.boardY = this.pad;
  }

  public screenToTile(clientX: number, clientY: number): Coord | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const gx = Math.floor((x - this.boardX) / this.cellSize);
    const gy = Math.floor((y - this.boardY) / this.cellSize);
    if (gx < 0 || gx >= GRID_SIZE || gy < 0 || gy >= GRID_SIZE) return null;
    return { x: gx, y: gy };
  }

  private tileCenter(c: Coord): { x: number; y: number } {
    return {
      x: this.boardX + (c.x + 0.5) * this.cellSize,
      y: this.boardY + (c.y + 0.5) * this.cellSize,
    };
  }

  private spawnBurst(c: Coord, color: string, count = 14, speed = 150): void {
    const center = this.tileCenter(c);
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
      const spd = speed * (0.4 + Math.random() * 0.8);
      this.particles.push({
        x: center.x,
        y: center.y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.45 + Math.random() * 0.25,
        maxLife: 0.7,
        size: 2.2 + Math.random() * 3.2,
        color,
      });
    }
  }

  private spawnFloat(c: Coord, text: string, color: string, scale = 1): void {
    const center = this.tileCenter(c);
    this.floats.push({
      x: center.x + (Math.random() - 0.5) * 16,
      y: center.y - this.cellSize * 0.28,
      vy: -42,
      text,
      color,
      life: 1.05,
      maxLife: 1.05,
      scale,
    });
  }

  public ingestEvents(events: readonly GameEvent[]): void {
    for (const ev of events) {
      switch (ev.type) {
        case 'MOVE': {
          const key = ev.actor === 'player' ? 'player' : ev.actor;
          this.visualPos.set(key, { x: ev.from.x, y: ev.from.y });
          break;
        }
        case 'KNOCKBACK': {
          const key = ev.targetId === 'player' ? 'player' : ev.targetId;
          this.visualPos.set(key, { x: ev.from.x, y: ev.from.y });
          if (ev.slammedWall || ev.hitVoid) {
            this.shakeMag = Math.max(this.shakeMag, 9);
            this.hitStopMs = Math.max(this.hitStopMs, 45);
          }
          break;
        }
        case 'DAMAGE': {
          const color = ev.targetId === 'player' ? '#f43f5e' : ev.isCrit ? '#fbbf24' : '#ffffff';
          const label =
            ev.blocked > 0 && ev.amount === ev.blocked
              ? `🛡 格挡 ${ev.blocked}`
              : `${ev.isCrit ? '⚡' : ''}-${ev.amount}`;
          this.spawnFloat(ev.pos, label, color, ev.isCrit ? 1.25 : 1.0);
          this.spawnBurst(ev.pos, color, ev.isCrit ? 18 : 10, ev.isCrit ? 190 : 125);
          this.shakeMag = Math.max(this.shakeMag, ev.isCrit ? 8 : 4.5);
          if (ev.isCrit || ev.amount >= 8) {
            this.hitStopMs = Math.max(this.hitStopMs, 40);
          }
          break;
        }
        case 'WALL_SLAM': {
          this.spawnFloat(ev.pos, `💥 撞墙 +${ev.damage}`, '#fb923c', 1.2);
          this.rings.push({
            center: ev.pos,
            color: '#fb923c',
            life: 0.42,
            maxLife: 0.42,
            maxRadius: this.cellSize * 1.15,
          });
          this.shakeMag = Math.max(this.shakeMag, 10);
          this.hitStopMs = Math.max(this.hitStopMs, 50);
          break;
        }
        case 'VOID_FALL': {
          this.spawnFloat(ev.pos, ev.instantKill ? '🕳 坠入深渊!' : `🕳 深渊压碎 -${ev.damage}`, '#a855f7', 1.3);
          this.spawnBurst(ev.pos, '#a855f7', 24, 210);
          this.shakeMag = Math.max(this.shakeMag, 11);
          this.hitStopMs = Math.max(this.hitStopMs, 55);
          break;
        }
        case 'HEAL': {
          this.spawnFloat(ev.pos, `+${ev.amount} HP`, '#34d399', 1.05);
          this.spawnBurst(ev.pos, '#34d399', 10, 90);
          break;
        }
        case 'SHIELD': {
          this.spawnFloat(ev.pos, `+${ev.amount} 盾`, '#60a5fa', 1.05);
          this.rings.push({
            center: ev.pos,
            color: '#60a5fa',
            life: 0.36,
            maxLife: 0.36,
            maxRadius: this.cellSize * 0.72,
          });
          break;
        }
        case 'RUNE_FORGE': {
          this.rings.push({
            center: { x: ev.rune.x, y: ev.rune.y },
            color: '#06d6a0',
            life: 0.4,
            maxLife: 0.4,
            maxRadius: this.cellSize * 0.65,
          });
          this.spawnBurst({ x: ev.rune.x, y: ev.rune.y }, '#06d6a0', 8, 95);
          break;
        }
        case 'RUNE_DETONATE': {
          this.rings.push({
            center: ev.pos,
            color: '#22d3ee',
            life: 0.48,
            maxLife: 0.48,
            maxRadius: this.cellSize * 1.55,
          });
          this.spawnBurst(ev.pos, '#22d3ee', 20, 180);
          this.shakeMag = Math.max(this.shakeMag, 8);
          break;
        }
        case 'BEAM': {
          this.beams.push({
            from: ev.from,
            to: ev.to,
            color: ev.color,
            life: 0.42,
            maxLife: 0.42,
            width: ev.reflected ? 10 : 7,
          });
          if (ev.reflected) {
            this.spawnFloat(ev.from, '🪞 反弹射束!', '#fbbf24', 1.15);
            this.shakeMag = Math.max(this.shakeMag, 8);
          }
          break;
        }
        case 'ARC_LIGHTNING': {
          this.arcs.push({
            points: ev.points,
            color: ev.color,
            life: 0.4,
            maxLife: 0.4,
          });
          break;
        }
        case 'SHOCKWAVE': {
          this.rings.push({
            center: ev.center,
            color: ev.color,
            life: 0.42,
            maxLife: 0.42,
            maxRadius: this.cellSize * 1.4,
          });
          break;
        }
        case 'ENEMY_DEATH': {
          this.spawnBurst(ev.pos, '#f59e0b', 26, 220);
          this.spawnBurst(ev.pos, '#f43f5e', 14, 150);
          this.rings.push({
            center: ev.pos,
            color: '#fbbf24',
            life: 0.5,
            maxLife: 0.5,
            maxRadius: this.cellSize * 1.2,
          });
          this.hitStopMs = Math.max(this.hitStopMs, 48);
          this.shakeMag = Math.max(this.shakeMag, 9);
          break;
        }
        case 'RULE_TRIGGER': {
          this.spawnFloat(
            { x: 3.5, y: 0.2 },
            `AST[#${ev.slotIndex + 1}] ×${ev.chainDepth}`,
            '#06d6a0',
            0.95,
          );
          break;
        }
        case 'BOSS_PHASE': {
          this.spawnFloat(ev.pos, '⚠ 语法过载二阶段!', '#f43f5e', 1.35);
          this.rings.push({
            center: ev.pos,
            color: '#f43f5e',
            life: 0.75,
            maxLife: 0.75,
            maxRadius: this.cellSize * 3.0,
          });
          this.shakeMag = 14;
          this.hitStopMs = 70;
          break;
        }
        default:
          break;
      }
    }
  }

  public render(state: GameState, dtMs: number): void {
    const safeDt = Math.min(50, Math.max(0, dtMs));
    if (this.hitStopMs > 0) {
      this.hitStopMs = Math.max(0, this.hitStopMs - safeDt);
      this.drawFrame(state);
      return;
    }

    const dt = safeDt / 1000;
    this.timeSec += dt;
    this.shakeMag = Math.max(0, this.shakeMag - dt * 28);

    // Lerp entity visual coordinates smoothly
    const lerpRate = Math.min(1, dt * 16);
    const syncPos = (key: string, tx: number, ty: number) => {
      const cur = this.visualPos.get(key);
      if (!cur) {
        this.visualPos.set(key, { x: tx, y: ty });
      } else {
        cur.x += (tx - cur.x) * lerpRate;
        cur.y += (ty - cur.y) * lerpRate;
      }
    };
    syncPos('player', state.player.x, state.player.y);
    for (const e of state.enemies) {
      if (e.hp > 0) syncPos(e.id, e.x, e.y);
    }

    // Update FX
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.life -= dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);

    for (const b of this.beams) b.life -= dt;
    this.beams = this.beams.filter((b) => b.life > 0);

    for (const a of this.arcs) a.life -= dt;
    this.arcs = this.arcs.filter((a) => a.life > 0);

    for (const r of this.rings) r.life -= dt;
    this.rings = this.rings.filter((r) => r.life > 0);

    for (const f of this.floats) {
      f.y += f.vy * dt;
      f.vy *= 0.95;
      f.life -= dt;
    }
    this.floats = this.floats.filter((f) => f.life > 0);

    this.drawFrame(state);
  }

  private drawFrame(state: GameState): void {
    const ctx = this.ctx;
    ctx.save();

    // Background obsidian gradient
    const bg = ctx.createRadialGradient(
      this.width * 0.5,
      this.height * 0.45,
      30,
      this.width * 0.5,
      this.height * 0.5,
      this.width * 0.72,
    );
    bg.addColorStop(0, '#101828');
    bg.addColorStop(1, '#060911');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.width, this.height);

    // Apply damped screen shake
    if (this.shakeMag > 0.2) {
      const sx = (Math.random() - 0.5) * this.shakeMag * 1.6;
      const sy = (Math.random() - 0.5) * this.shakeMag * 1.6;
      ctx.translate(sx, sy);
    }

    // Subtle board outer frame glow
    const boardPixelSize = this.cellSize * GRID_SIZE;
    ctx.strokeStyle = 'rgba(6, 214, 160, 0.26)';
    ctx.lineWidth = 2;
    ctx.strokeRect(this.boardX - 4, this.boardY - 4, boardPixelSize + 8, boardPixelSize + 8);

    // Coordinate labels A-H / 1-8
    ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.font = '600 11px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < GRID_SIZE; i++) {
      const colChar = String.fromCharCode(65 + i);
      ctx.fillText(colChar, this.boardX + (i + 0.5) * this.cellSize, this.boardY - 14);
      ctx.fillText(String(i + 1), this.boardX - 16, this.boardY + (i + 0.5) * this.cellSize);
    }

    // 1. Draw 8x8 tiles
    for (let y = 0; y < GRID_SIZE; y++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        this.drawTile(x, y, state.grid[y][x]);
      }
    }

    // 2. Draw enemy telegraphed intent danger overlays
    this.drawEnemyTelegraphs(state);

    // 3. Draw valid move & tutorial highlights
    this.drawActionHighlights(state);

    // 4. Draw forged runes
    for (const rune of state.runes) {
      this.drawRune(rune);
    }

    // 5. Draw live hover preview (ghost knockback arrows, forged runes, beam/arc lines)
    if (this.activePreview && this.activePreview.valid) {
      this.drawHoverPreview(state, this.activePreview);
    }

    // 6. Draw entities (enemies + player)
    for (const enemy of state.enemies) {
      if (enemy.hp > 0) this.drawEnemy(enemy, state);
    }
    this.drawPlayer(state);

    // 7. Draw active FX layers
    this.drawFx();

    // 8. Subtle CRT scanline sheen
    ctx.fillStyle = 'rgba(255, 255, 255, 0.014)';
    for (let y = 0; y < this.height; y += 4) {
      ctx.fillRect(0, y, this.width, 1);
    }

    ctx.restore();
  }

  private drawTile(x: number, y: number, tile: TileType): void {
    const ctx = this.ctx;
    const px = this.boardX + x * this.cellSize;
    const py = this.boardY + y * this.cellSize;
    const s = this.cellSize;
    const inset = 2;

    if (tile === 'floor') {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#0f1726' : '#121c2e';
      ctx.fillRect(px + inset, py + inset, s - inset * 2, s - inset * 2);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + inset + 0.5, py + inset + 0.5, s - inset * 2 - 1, s - inset * 2 - 1);
    } else if (tile === 'wall') {
      const grad = ctx.createLinearGradient(px, py, px + s, py + s);
      grad.addColorStop(0, '#334155');
      grad.addColorStop(1, '#1e293b');
      ctx.fillStyle = grad;
      ctx.fillRect(px + 2, py + 2, s - 4, s - 4);
      // Bevel top highlight
      ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
      ctx.fillRect(px + 4, py + 4, s - 8, 4);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 3, py + 3, s - 6, s - 6);
      // Center emblem
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
      ctx.beginPath();
      ctx.moveTo(px + 12, py + s - 12);
      ctx.lineTo(px + s - 12, py + 12);
      ctx.stroke();
    } else if (tile === 'void') {
      ctx.fillStyle = '#04050b';
      ctx.fillRect(px + 2, py + 2, s - 4, s - 4);
      const pulse = 0.5 + 0.5 * Math.sin(this.timeSec * 3.1 + x + y);
      ctx.strokeStyle = `rgba(168, 85, 247, ${0.4 + pulse * 0.35})`;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 4, py + 4, s - 8, s - 8);
      ctx.beginPath();
      ctx.arc(px + s / 2, py + s / 2, s * (0.2 + pulse * 0.06), 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(192, 132, 252, 0.55)';
      ctx.font = '700 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('深渊', px + s / 2, py + s / 2);
    } else if (tile === 'magma') {
      const glow = 0.5 + 0.5 * Math.sin(this.timeSec * 4.2 + x * 1.3 + y);
      ctx.fillStyle = '#290e10';
      ctx.fillRect(px + 2, py + 2, s - 4, s - 4);
      ctx.fillStyle = `rgba(239, 68, 68, ${0.22 + glow * 0.2})`;
      ctx.fillRect(px + 5, py + 5, s - 10, s - 10);
      ctx.strokeStyle = `rgba(251, 146, 60, ${0.55 + glow * 0.35})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px + 10, py + s * 0.35);
      ctx.lineTo(px + s * 0.5, py + s * 0.55);
      ctx.lineTo(px + s - 10, py + s * 0.32);
      ctx.stroke();
      ctx.fillStyle = 'rgba(253, 186, 116, 0.72)';
      ctx.font = '700 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('熔岩', px + s / 2, py + s * 0.74);
    } else if (tile === 'conduit') {
      ctx.fillStyle = '#0c1f2c';
      ctx.fillRect(px + 2, py + 2, s - 4, s - 4);
      const pulse = 0.5 + 0.5 * Math.sin(this.timeSec * 4.5 + x * 2);
      ctx.strokeStyle = `rgba(34, 211, 238, ${0.45 + pulse * 0.4})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px + s / 2, py + s / 2, s * 0.3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#22d3ee';
      ctx.font = '700 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⚡', px + s / 2, py + s / 2);
    }
  }

  private drawEnemyTelegraphs(state: GameState): void {
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(this.timeSec * 5.2);
    const dangerCounts = new Map<string, { x: number; y: number; totalDmg: number }>();

    for (const enemy of state.enemies) {
      if (enemy.hp <= 0) continue;
      if (enemy.intent.damage > 0) {
        for (const t of enemy.intent.targetTiles) {
          const k = `${t.x},${t.y}`;
          const prev = dangerCounts.get(k);
          if (prev) prev.totalDmg += enemy.intent.damage;
          else dangerCounts.set(k, { x: t.x, y: t.y, totalDmg: enemy.intent.damage });
        }
        // Draw crisp dashed aim sightline for beam enemies
        if (enemy.intent.type === 'beam' && enemy.intent.targetTiles.length > 0) {
          const from = this.tileCenter(enemy);
          const to = this.tileCenter(enemy.intent.targetTiles[enemy.intent.targetTiles.length - 1]);
          ctx.save();
          ctx.strokeStyle = `rgba(244, 63, 94, ${0.35 + pulse * 0.3})`;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    for (const cell of dangerCounts.values()) {
      const px = this.boardX + cell.x * this.cellSize;
      const py = this.boardY + cell.y * this.cellSize;
      ctx.fillStyle = `rgba(244, 63, 94, ${0.14 + pulse * 0.12})`;
      ctx.fillRect(px + 3, py + 3, this.cellSize - 6, this.cellSize - 6);
      ctx.strokeStyle = `rgba(244, 63, 94, ${0.52 + pulse * 0.35})`;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 4, py + 4, this.cellSize - 8, this.cellSize - 8);

      // Tiny danger damage tag in top-right corner
      ctx.fillStyle = 'rgba(244, 63, 94, 0.88)';
      ctx.font = '700 10px ui-monospace, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(`!${cell.totalDmg}`, px + this.cellSize - 6, py + 5);
    }
  }

  private drawActionHighlights(state: GameState): void {
    const ctx = this.ctx;
    if (state.phase !== 'battle') return;

    // Valid move tiles (soft cyan brackets)
    for (const m of this.validMoves) {
      const px = this.boardX + m.x * this.cellSize;
      const py = this.boardY + m.y * this.cellSize;
      const isHover = this.hoveredTile && this.hoveredTile.x === m.x && this.hoveredTile.y === m.y;
      ctx.fillStyle = isHover ? 'rgba(6, 214, 160, 0.25)' : 'rgba(6, 214, 160, 0.09)';
      ctx.fillRect(px + 3, py + 3, this.cellSize - 6, this.cellSize - 6);
      ctx.strokeStyle = isHover ? '#06d6a0' : 'rgba(6, 214, 160, 0.45)';
      ctx.lineWidth = isHover ? 2.2 : 1.2;
      this.drawCornerBrackets(px + 5, py + 5, this.cellSize - 10, 8);
    }

    // Valid strike target enemies (amber crosshair brackets)
    for (const e of state.enemies) {
      if (e.hp <= 0 || !this.validStrikeIds.has(e.id)) continue;
      const px = this.boardX + e.x * this.cellSize;
      const py = this.boardY + e.y * this.cellSize;
      const isHover = this.hoveredTile && this.hoveredTile.x === e.x && this.hoveredTile.y === e.y;
      ctx.strokeStyle = isHover ? '#fbbf24' : 'rgba(245, 158, 11, 0.72)';
      ctx.lineWidth = isHover ? 2.8 : 1.8;
      this.drawCornerBrackets(px + 4, py + 4, this.cellSize - 8, 10);
    }

    // Tutorial pulsing spotlight tiles
    if (this.tutorialHighlightTiles.length > 0) {
      const pulse = 0.5 + 0.5 * Math.sin(this.timeSec * 6.5);
      for (const c of this.tutorialHighlightTiles) {
        const px = this.boardX + c.x * this.cellSize;
        const py = this.boardY + c.y * this.cellSize;
        ctx.strokeStyle = `rgba(250, 204, 21, ${0.55 + pulse * 0.45})`;
        ctx.lineWidth = 3;
        ctx.strokeRect(px + 2, py + 2, this.cellSize - 4, this.cellSize - 4);
      }
    }
  }

  private drawCornerBrackets(x: number, y: number, size: number, len: number): void {
    const ctx = this.ctx;
    ctx.beginPath();
    // TL
    ctx.moveTo(x, y + len);
    ctx.lineTo(x, y);
    ctx.lineTo(x + len, y);
    // TR
    ctx.moveTo(x + size - len, y);
    ctx.lineTo(x + size, y);
    ctx.lineTo(x + size, y + len);
    // BR
    ctx.moveTo(x + size, y + size - len);
    ctx.lineTo(x + size, y + size);
    ctx.lineTo(x + size - len, y + size);
    // BL
    ctx.moveTo(x + len, y + size);
    ctx.lineTo(x, y + size);
    ctx.lineTo(x, y + size - len);
    ctx.stroke();
  }

  private drawRune(rune: RuneEntity): void {
    const ctx = this.ctx;
    const c = this.tileCenter(rune);
    const r = this.cellSize * 0.3;
    const color =
      rune.type === 'arc'
        ? '#22d3ee'
        : rune.type === 'frost'
          ? '#60a5fa'
          : rune.type === 'ember'
            ? '#fb923c'
            : '#c084fc';

    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(this.timeSec * 0.85);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.fillStyle = `${color}26`;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r, 0);
    ctx.lineTo(0, r);
    ctx.lineTo(-r, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = color;
    ctx.font = '700 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(rune.type === 'arc' ? '⚡' : rune.type === 'frost' ? '❄' : rune.type === 'ember' ? '🔥' : '◎', c.x, c.y);

    // TTL pill
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(c.x + r * 0.35, c.y + r * 0.35, 16, 13);
    ctx.fillStyle = color;
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.fillText(`${rune.ttl}`, c.x + r * 0.35 + 8, c.y + r * 0.35 + 6.5);
  }

  private drawHoverPreview(state: GameState, preview: ActionPreview): void {
    const ctx = this.ctx;
    ctx.save();

    // Forged rune ghost preview
    for (const rc of preview.forgedRunes) {
      const c = this.tileCenter(rc);
      ctx.strokeStyle = 'rgba(6, 214, 160, 0.9)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(c.x, c.y, this.cellSize * 0.28, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Preview beam / lightning paths
    for (const ev of preview.events) {
      if (ev.type === 'ARC_LIGHTNING' && ev.points.length >= 2) {
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.78)';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        const p0 = this.tileCenter(ev.points[0]);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i < ev.points.length; i++) {
          const pi = this.tileCenter(ev.points[i]);
          ctx.lineTo(pi.x, pi.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (ev.type === 'BEAM') {
        const a = this.tileCenter(ev.from);
        const b = this.tileCenter(ev.to);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
        ctx.lineWidth = 4;
        ctx.setLineDash([8, 4]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Knockback ghost arrows
    for (const kb of preview.knockbackMoves) {
      const a = this.tileCenter(kb.from);
      const b = this.tileCenter(kb.to);
      ctx.strokeStyle = kb.hitVoid ? '#c084fc' : kb.slammedWall ? '#fb923c' : '#fbbf24';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.fillStyle = kb.hitVoid ? '#c084fc' : '#fb923c';
      ctx.beginPath();
      ctx.arc(b.x, b.y, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Predicted damage badges over affected enemies
    const killedSet = new Set(preview.killedIds);
    for (const [eid, dmg] of Object.entries(preview.damageByTarget)) {
      const enemy = state.enemies.find((e) => e.id === eid);
      if (!enemy) continue;
      const c = this.tileCenter(enemy);
      const isKill = killedSet.has(eid);
      const text = isKill ? `☠ -${dmg}` : `-${dmg}`;
      ctx.fillStyle = isKill ? '#ef4444' : '#f59e0b';
      const bw = Math.max(36, text.length * 8 + 10);
      ctx.fillRect(c.x - bw / 2, c.y - this.cellSize * 0.48, bw, 17);
      ctx.fillStyle = '#090d14';
      ctx.font = '800 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, c.x, c.y - this.cellSize * 0.48 + 8.5);
    }

    ctx.restore();
  }

  private drawPlayer(state: GameState): void {
    const ctx = this.ctx;
    const vp = this.visualPos.get('player') ?? { x: state.player.x, y: state.player.y };
    const cx = this.boardX + (vp.x + 0.5) * this.cellSize;
    const cy = this.boardY + (vp.y + 0.5) * this.cellSize;
    const r = this.cellSize * 0.32;

    ctx.save();

    // Shield hex aura
    if (state.player.shield > 0) {
      ctx.strokeStyle = 'rgba(96, 165, 250, 0.85)';
      ctx.fillStyle = 'rgba(59, 130, 246, 0.16)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Rotating outer syntax ring
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.timeSec * 1.1);
    ctx.strokeStyle = 'rgba(6, 214, 160, 0.72)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.08, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Core hexagon body
    const grad = ctx.createRadialGradient(cx - 4, cy - 4, 2, cx, cy, r);
    grad.addColorStop(0, '#5eead4');
    grad.addColorStop(0.65, '#06d6a0');
    grad.addColorStop(1, '#0f766e');
    ctx.fillStyle = grad;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = (Math.PI / 3) * i - Math.PI / 6;
      const px = cx + Math.cos(ang) * r * 0.85;
      const py = cy + Math.sin(ang) * r * 0.85;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ecfeff';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Directional visor dot
    const vx = cx + state.player.facing.dx * r * 0.45;
    const vy = cy + state.player.facing.dy * r * 0.45;
    ctx.fillStyle = '#090d14';
    ctx.beginPath();
    ctx.arc(vx, vy, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(vx, vy, 2.3, 0, Math.PI * 2);
    ctx.fill();

    // Mini HP bar under player
    this.drawHealthBar(cx, cy + r * 1.18, this.cellSize * 0.72, state.player.hp, state.player.maxHp, state.player.shield, '#06d6a0');
    ctx.restore();
  }

  private drawEnemy(enemy: EnemyState, _state: GameState): void {
    const ctx = this.ctx;
    const vp = this.visualPos.get(enemy.id) ?? { x: enemy.x, y: enemy.y };
    const cx = this.boardX + (vp.x + 0.5) * this.cellSize;
    const cy = this.boardY + (vp.y + 0.5) * this.cellSize;
    const r = this.cellSize * (enemy.isBoss ? 0.39 : enemy.isElite ? 0.35 : 0.29);

    ctx.save();

    // Boss/Elite halo
    if (enemy.isBoss || enemy.isElite) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-this.timeSec * (enemy.bossPhase >= 2 ? 2.4 : 1.0));
      ctx.strokeStyle = enemy.isBoss ? (enemy.bossPhase >= 2 ? '#f43f5e' : '#f59e0b') : '#fbbf24';
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 4]);
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Distinct geometric silhouette by type
    ctx.beginPath();
    if (enemy.type === 'stalker') {
      ctx.fillStyle = '#e11d48';
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r * 0.85, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r * 0.85, cy);
      ctx.closePath();
    } else if (enemy.type === 'prism') {
      ctx.fillStyle = '#f59e0b';
      const ang = Math.atan2(enemy.facing.dy, enemy.facing.dx);
      for (let i = 0; i < 3; i++) {
        const a = ang + (i * Math.PI * 2) / 3;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else if (enemy.type === 'sentinel') {
      ctx.fillStyle = '#64748b';
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else if (enemy.type === 'weaver') {
      ctx.fillStyle = '#9333ea';
      for (let i = 0; i < 8; i++) {
        const rad = i % 2 === 0 ? r : r * 0.56;
        const a = (Math.PI / 4) * i + this.timeSec * 0.5;
        const px = cx + Math.cos(a) * rad;
        const py = cy + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else if (enemy.type === 'elite_twins') {
      ctx.fillStyle = '#f97316';
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy - r * 0.25);
      ctx.lineTo(cx + r * 0.65, cy + r);
      ctx.lineTo(cx - r * 0.65, cy + r);
      ctx.lineTo(cx - r, cy - r * 0.25);
      ctx.closePath();
    } else if (enemy.type === 'elite_conduit') {
      ctx.fillStyle = '#0ea5e9';
      ctx.arc(cx, cy, r * 0.85, 0, Math.PI * 2);
    } else {
      // Boss AXIOM-0
      const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
      grad.addColorStop(0, enemy.bossPhase >= 2 ? '#fda4af' : '#fde68a');
      grad.addColorStop(0.6, enemy.bossPhase >= 2 ? '#e11d48' : '#d97706');
      grad.addColorStop(1, '#4c0519');
      ctx.fillStyle = grad;
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 4) * i + this.timeSec * 0.4;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }
    ctx.fill();
    ctx.strokeStyle = enemy.frozen > 0 ? '#93c5fd' : '#fff1f2';
    ctx.lineWidth = enemy.isBoss ? 2.4 : 1.5;
    ctx.stroke();

    // Inner core eye
    ctx.fillStyle = '#090d14';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = enemy.isBoss ? '#fbbf24' : '#ffffff';
    ctx.beginPath();
    ctx.arc(cx + enemy.facing.dx * 2, cy + enemy.facing.dy * 2, r * 0.14, 0, Math.PI * 2);
    ctx.fill();

    // Status pills (frozen / burn / vulnerable / armor)
    let badgeX = cx - this.cellSize * 0.36;
    const badgeY = cy - r * 1.15;
    ctx.font = '700 10px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (enemy.armor > 0) {
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(`⛨${enemy.armor}`, badgeX, badgeY);
      badgeX += 20;
    }
    if (enemy.frozen > 0) {
      ctx.fillStyle = '#60a5fa';
      ctx.fillText('❄', badgeX, badgeY);
      badgeX += 14;
    }
    if (enemy.burn > 0) {
      ctx.fillStyle = '#fb923c';
      ctx.fillText(`🔥${enemy.burn}`, badgeX, badgeY);
      badgeX += 20;
    }
    if (enemy.vulnerable > 0) {
      ctx.fillStyle = '#a3e635';
      ctx.fillText('▼', badgeX, badgeY);
    }

    this.drawHealthBar(cx, cy + r * 1.16, this.cellSize * 0.74, enemy.hp, enemy.maxHp, enemy.shield, enemy.isBoss ? '#f59e0b' : '#f43f5e');
    ctx.restore();
  }

  private drawHealthBar(
    cx: number,
    y: number,
    width: number,
    hp: number,
    maxHp: number,
    shield: number,
    color: string,
  ): void {
    const ctx = this.ctx;
    const x = cx - width / 2;
    const h = 6;
    ctx.fillStyle = 'rgba(9, 13, 20, 0.9)';
    ctx.fillRect(x - 1, y - 1, width + 2, h + 2);
    const ratio = maxHp > 0 ? Math.max(0, Math.min(1, hp / maxHp)) : 0;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, width * ratio, h);

    if (shield > 0) {
      ctx.strokeStyle = '#60a5fa';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - 1, y - 1, width + 2, h + 2);
    }

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = shield > 0 ? `${hp}+${shield}` : `${hp}`;
    ctx.fillText(label, cx, y + h / 2 + 0.5);
  }

  private drawFx(): void {
    const ctx = this.ctx;

    // Expanding shockwave rings
    for (const r of this.rings) {
      const p = 1 - r.life / r.maxLife;
      const c = this.tileCenter(r.center);
      ctx.save();
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = Math.max(0, 1 - p);
      ctx.lineWidth = 3.5 * (1 - p * 0.6);
      ctx.beginPath();
      ctx.arc(c.x, c.y, 8 + p * r.maxRadius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Laser beams
    for (const b of this.beams) {
      const a = this.tileCenter(b.from);
      const t = this.tileCenter(b.to);
      const alpha = Math.max(0, b.life / b.maxLife);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = b.width * (0.6 + alpha * 0.6);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(t.x, t.y);
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(2, b.width * 0.35);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(t.x, t.y);
      ctx.stroke();
      ctx.restore();
    }

    // Jagged lightning arcs
    for (const arc of this.arcs) {
      if (arc.points.length < 2) continue;
      const alpha = Math.max(0, arc.life / arc.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = arc.color;
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i < arc.points.length - 1; i++) {
        const p1 = this.tileCenter(arc.points[i]);
        const p2 = this.tileCenter(arc.points[i + 1]);
        const mx = (p1.x + p2.x) / 2 + (Math.random() - 0.5) * 18;
        const my = (p1.y + p2.y) / 2 + (Math.random() - 0.5) * 18;
        if (i === 0) ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(mx, my);
        ctx.lineTo(p2.x, p2.y);
      }
      ctx.stroke();
      ctx.strokeStyle = '#e0f2fe';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }

    // Particles
    for (const p of this.particles) {
      const alpha = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      ctx.restore();
    }

    // Floating combat texts
    for (const f of this.floats) {
      const alpha = Math.max(0, Math.min(1, (f.life / f.maxLife) * 1.4));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `800 ${Math.round(13 * f.scale)}px ui-monospace, "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(6, 9, 17, 0.85)';
      ctx.fillText(f.text, f.x + 1.5, f.y + 1.5);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
      ctx.restore();
    }
  }
}
