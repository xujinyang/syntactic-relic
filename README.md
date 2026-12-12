# 词元熔炉 · SYNTACTIC RELIC

**Play online (GitHub Pages):** <https://xujinyang.github.io/syntactic-relic/>

A zero-dependency HTML5 Canvas 2D + Web Audio real-time AST rule-compiling tactical roguelike built for the **2026–2027 YCMA Token Burning Creation Competition (Game Track — Playable Prototype)**.

## Core Gameplay

- **Real-Time AST Rule Compiler (src/engine/compiler.ts)**: Maintain 3 live rule pipelines structured as [Trigger] -> [Verb] -> [Modifier] using 36 syntactic tokens and 12 relics. Click any rule slot chip and inventory chip to hot-swap and recompile rules mid-combat.
- **100% Transparent Hover Preview**: Hovering any reachable tile or enemy runs an immutable simulation step to preview exact damage, lethal marks, knockback deflection arrows, pending runes, and highlights the rule slots that will fire.
- **8×8 Tactical Grid & 6-Floor Campaign**: Deterministic seeded maps (YCMA-YYYYMMDD daily seed supported) with BFS connectivity checks, 7 telegraphed enemy types, Floor 3 & Floor 5 elites, and Floor 6 two-phase boss **AXIOM-0**.
- **Zero External Runtime Assets**: High-DPI Canvas 2D renderer with hit-stop, damped screen shake, lightning arcs, laser beams, and procedural pentatonic Web Audio synthesis (dependencies: {}, total static bundle ~125.7 KB / 40.6 KB gzipped).

## Verification & 10,000-Run Monte Carlo Simulation

- **Unit Tests (
pm test)**: 23/23 passing (covering all 12×14 = 168 verb×modifier pairs, recursion depth caps, knockback collisions, preview-execution parity, AI, and boss phase 2).
- **10,000-Run Headless Simulation (alance-report.json)**:
  - **0 crashes / 0 infinite loops / 0 NaN** across 10,000 full campaigns.
  - Archetype strategy win rates: **Arc Forger 78.40%**, **Mirror Counter 70.16%**, **Gravity Striker 86.00%** vs **Greedy Baseline 18.40%** (+52 to +68 pp tactical depth gap).

## Quick Start

```bash
npm ci
npm test          # Vitest unit tests (23/23)
npm run sim       # 10,000-run headless Monte Carlo simulation
npm run build     # TypeScript strict check + Vite production bundle
npm run dev       # Local dev server (port 5174)
```
