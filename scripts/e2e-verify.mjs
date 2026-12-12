import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const CHROME_CANDIDATES = [
  'C:\\Users\\wu\\AppData\\Local\\ms-playwright\\chromium-1254\\chrome-win64\\chrome.exe',
  'C:\\Users\\wu\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1254\\chrome-headless-shell-win64\\chrome-headless-shell.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server did not respond at ${url} within ${timeoutMs}ms`);
}

async function main() {
  const verifyDir = resolve(process.cwd(), 'verify');
  mkdirSync(verifyDir, { recursive: true });

  const port = 4174;
  const url = `http://127.0.0.1:${port}/`;
  const preview = spawn('cmd.exe', ['/c', 'npx', 'vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    stdio: 'pipe',
    cwd: process.cwd(),
  });

  const consoleErrors = [];
  const pageErrors = [];
  let exitCode = 0;

  try {
    await waitForServer(url);
    const executablePath = findChrome();
    const browser = await chromium.launch({
      headless: true,
      executablePath,
      args: ['--no-sandbox', '--disable-gpu-sandbox'],
    });
    const context = await browser.newContext({ viewport: { width: 1366, height: 840 }, deviceScaleFactor: 1 });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });

    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(450);

    // 1. Capture Title / Archetype Modal
    await page.screenshot({ path: resolve(verifyDir, '01-title.png') });

    // Start run as Arc Forger with fixed deterministic seed
    await page.fill('#input-seed', 'YCMA-PLAYTEST-2026');
    await page.click('#btn-start-run');
    await page.waitForTimeout(400);

    const initialState = await page.evaluate(() => window.__YCMA_DEBUG__.getStateSummary());

    // Check Canvas non-empty rendered pixels
    const canvasCheck = await page.evaluate(() => {
      const c = document.getElementById('game-canvas');
      const ctx = c.getContext('2d');
      const img = ctx.getImageData(0, 0, c.width, c.height).data;
      const sampleColors = new Set();
      let nonBlack = 0;
      for (let i = 0; i < img.length; i += 64) {
        const r = img[i];
        const g = img[i + 1];
        const b = img[i + 2];
        if (r > 15 || g > 15 || b > 15) nonBlack += 1;
        sampleColors.add(`${r >> 4},${g >> 4},${b >> 4}`);
      }
      return { width: c.width, height: c.height, nonBlackSamples: nonBlack, uniqueColorBuckets: sampleColors.size };
    });

    // 2. Hover a valid move tile toward enemy and capture live AST preview
    const moveTarget = initialState.validMoves.reduce((best, cur) =>
      cur.x > best.x ? cur : best,
    );
    const movePt = await page.evaluate(
      ([gx, gy]) => window.__YCMA_DEBUG__.getTileScreenCenter(gx, gy),
      [moveTarget.x, moveTarget.y],
    );
    await page.mouse.move(movePt.x, movePt.y);
    await page.waitForTimeout(300);
    await page.screenshot({ path: resolve(verifyDir, '02-hover-preview.png') });

    // 3. Click to move -> forge arc rune behind player & trigger AST!
    await page.mouse.click(movePt.x, movePt.y);
    await page.waitForTimeout(450);
    const afterMove = await page.evaluate(() => window.__YCMA_DEBUG__.getStateSummary());
    await page.screenshot({ path: resolve(verifyDir, '03-after-move-rune.png') });

    // 4. Perform Strike (if target available) or Focus Shield
    if (afterMove.validStrikes.length > 0) {
      const st = afterMove.validStrikes[0];
      const stPt = await page.evaluate(
        ([gx, gy]) => window.__YCMA_DEBUG__.getTileScreenCenter(gx, gy),
        [st.x, st.y],
      );
      await page.mouse.move(stPt.x, stPt.y);
      await page.waitForTimeout(250);
      await page.mouse.click(stPt.x, stPt.y);
      await page.waitForTimeout(450);
    } else {
      await page.click('#btn-focus');
      await page.waitForTimeout(350);
    }
    const afterAction2 = await page.evaluate(() => window.__YCMA_DEBUG__.getStateSummary());

    // 5. Hot-swap a rule token in the right-hand Compiler Workbench!
    await page.click('.rule-slot[data-slot-index="0"] .token-chip[data-kind="modifier"]');
    await page.waitForTimeout(200);
    await page.click('.inv-chip.kind-modifier.match-highlight');
    await page.waitForTimeout(300);
    const afterSwap = await page.evaluate(() => window.__YCMA_DEBUG__.getStateSummary());

    // End Turn 1 -> enemy resolves -> Turn 2 begins
    await page.click('#btn-end-turn');
    await page.waitForTimeout(550);
    const turn2State = await page.evaluate(() => window.__YCMA_DEBUG__.getStateSummary());

    // Move again in Turn 2 to forge another rune & hover a strike/move for showcase screenshot!
    if (turn2State.phase === 'battle' && turn2State.validMoves.length > 0) {
      const m2 = turn2State.validMoves[0];
      const pt2 = await page.evaluate(
        ([gx, gy]) => window.__YCMA_DEBUG__.getTileScreenCenter(gx, gy),
        [m2.x, m2.y],
      );
      await page.mouse.click(pt2.x, pt2.y);
      await page.waitForTimeout(450);
    }
    const midTurn2 = await page.evaluate(() => window.__YCMA_DEBUG__.getStateSummary());
    if (midTurn2.phase === 'battle') {
      const hoverTarget = midTurn2.validStrikes[0] ?? midTurn2.validMoves[0];
      if (hoverTarget) {
        const hPt = await page.evaluate(
          ([gx, gy]) => window.__YCMA_DEBUG__.getTileScreenCenter(gx, gy),
          [hoverTarget.x, hoverTarget.y],
        );
        await page.mouse.move(hPt.x, hPt.y);
        await page.waitForTimeout(300);
      }
    }

    // Main Showcase Screenshot (clean live mid-turn combat with runes, telegraphs, preview, compiled rules)
    await page.screenshot({ path: resolve(verifyDir, 'ycma-preview.png') });

    // Also verify Codex opens cleanly
    await page.click('#btn-codex');
    await page.waitForTimeout(250);
    await page.screenshot({ path: resolve(verifyDir, '05-codex.png') });
    await page.click('#btn-close-codex');

    await browser.close();

    const summary = {
      url,
      executablePath: executablePath || 'playwright-default',
      consoleErrors,
      pageErrors,
      canvasCheck,
      assertions: {
        zeroConsoleErrors: consoleErrors.length === 0,
        zeroPageErrors: pageErrors.length === 0,
        canvasNonEmpty: canvasCheck.nonBlackSamples > 100 && canvasCheck.uniqueColorBuckets >= 12,
        playerMovedAndForgedRune:
          (afterMove.player.x !== initialState.player.x || afterMove.player.y !== initialState.player.y) &&
          afterMove.runesCount >= 1,
        tutorialProgressed: afterMove.tutorialStep !== initialState.tutorialStep,
        ruleHotSwapped: afterSwap.compiledFormulas[0] !== afterAction2.compiledFormulas[0],
        turnAdvancedTo2: turn2State.turn >= 2,
      },
      snapshots: {
        initial: {
          floor: initialState.floor,
          turn: initialState.turn,
          player: initialState.player,
          runes: initialState.runesCount,
          formula0: initialState.compiledFormulas[0],
        },
        afterMove: {
          player: afterMove.player,
          runes: afterMove.runesCount,
          rulesTriggered: afterMove.stats.rulesTriggered,
          tutorialStep: afterMove.tutorialStep,
        },
        afterSwap: {
          formula0: afterSwap.compiledFormulas[0],
        },
        turn2: {
          turn: turn2State.turn,
          phase: turn2State.phase,
          player: turn2State.player,
          livingEnemies: turn2State.livingEnemies.length,
          rulesTriggered: midTurn2.stats.rulesTriggered,
        },
      },
    };

    writeFileSync(resolve(verifyDir, 'e2e-report.json'), JSON.stringify(summary, null, 2), 'utf-8');
    console.log(JSON.stringify(summary, null, 2));

    const allPassed = Object.values(summary.assertions).every(Boolean);
    if (!allPassed) {
      exitCode = 1;
    }
  } finally {
    try {
      spawnSync('taskkill', ['/pid', String(preview.pid), '/f', '/t'], { stdio: 'ignore' });
    } catch {
      // ignore
    }
    try {
      preview.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
