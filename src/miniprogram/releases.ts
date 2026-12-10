import fs from 'node:fs';
import path from 'node:path';
import type { Miniprogram } from '../db/miniprograms.js';
import {
  ensureProjectSkeleton,
  getDefaultServerEntryTemplate,
  getMiniprogramProjectDir,
  getMiniprogramProjectPaths,
  type MiniprogramProjectPaths,
} from './storage.js';

export function getReleasesRootDir(appId: string): string {
  return path.join(getMiniprogramProjectDir(appId), 'releases');
}

export function getReleaseSnapshotDir(appId: string, version: number): string {
  return path.join(getReleasesRootDir(appId), `v${version}`);
}

export function createReleaseSnapshot(appId: string, version: number): string {
  const paths = getMiniprogramProjectPaths(appId);
  const distIndex = path.join(paths.distDir, 'index.html');
  if (!fs.existsSync(distIndex)) {
    throw new Error('构建产物 dist/index.html 不存在，请先构建项目后再发布');
  }

  const snapshotDir = getReleaseSnapshotDir(appId, version);
  const snapshotDistDir = path.join(snapshotDir, 'dist');
  fs.rmSync(snapshotDir, { recursive: true, force: true });
  fs.mkdirSync(snapshotDistDir, { recursive: true });
  fs.cpSync(paths.distDir, snapshotDistDir, { recursive: true });

  // Also preserve metadata manifest inside the snapshot
  fs.writeFileSync(
    path.join(snapshotDir, 'release.json'),
    JSON.stringify(
      {
        appId,
        version,
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf8',
  );
  return snapshotDir;
}

export function resolvePublishedDistDir(project: Miniprogram): string {
  if (project.publishedVersion > 0) {
    const versionedDist = path.join(getReleaseSnapshotDir(project.appId, project.publishedVersion), 'dist');
    if (fs.existsSync(path.join(versionedDist, 'index.html'))) {
      return versionedDist;
    }
  }
  return project.distDir;
}

export function initializeMinigameTemplate(input: {
  appId: string;
  name?: string;
  prompt?: string;
  notes?: string;
  templateName?: string;
}): MiniprogramProjectPaths {
  const paths = ensureProjectSkeleton(input.appId);
  const displayName = (input.name || input.appId).trim();
  const prompt = (input.prompt || '互动小游戏').trim();
  const notes = (input.notes || '无').trim();
  const templateName = input.templateName || 'canvas-2d';
  const apiPrefix = `/api/minigame/${input.appId}`;

  const writeFile = (target: string, content: string) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  };

  writeFile(
    paths.readmePath,
    `# ${displayName}（AI 小游戏）

由「织机智造 AI 智能体创作平台」初始化的 HTML5 小游戏项目。

## 项目信息
- App ID: \`${input.appId}\`
- 类型: AI 小游戏（MiniGame）
- 引擎模板: \`${templateName}\`
- 访问路径: \`/minigame/${input.appId}/\`
- 平台 SDK 前缀: \`${apiPrefix}/sdk/*\`

## 初始创意需求
${prompt}

## 备注
${notes}
`,
  );

  writeFile(
    path.join(paths.docsDir, 'requirement.md'),
    `# 小游戏策划案：${displayName}\n\n## 核心玩法\n\n${prompt}\n\n## 交互与适配要求\n- 同时支持移动端触屏与桌面端键盘/鼠标操作\n- 集成织机智造 LoomGame SDK（实时排行榜与云存档）\n- 具备开始界面、实时计分、结算与重新开始闭环\n`,
  );
  writeFile(
    path.join(paths.docsDir, 'architecture.md'),
    `# Architecture\n\n- Engine: HTML5 Canvas 2D / Vite\n- Runtime SDK: \`${apiPrefix}/sdk/leaderboard\`, \`${apiPrefix}/sdk/save\`, \`${apiPrefix}/sdk/me\`\n- Build Output: \`dist/\`\n`,
  );
  writeFile(
    path.join(paths.docsDir, 'api.md'),
    `# Game SDK & Custom API\n\n- 获取当前玩家信息：\`GET ${apiPrefix}/sdk/me\`\n- 提交分数：\`POST ${apiPrefix}/sdk/leaderboard\` \`{ score, player_name, meta }\`\n- 读取排行榜：\`GET ${apiPrefix}/sdk/leaderboard?limit=20\`\n- 云存档读取/写入：\`GET/POST ${apiPrefix}/sdk/save\`\n`,
  );

  writeFile(
    path.join(paths.serverDir, 'package.json'),
    JSON.stringify(
      {
        name: `${input.appId.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}-server`,
        private: true,
        version: '0.1.0',
        type: 'module',
        dependencies: {},
      },
      null,
      2,
    ),
  );
  writeFile(path.join(paths.serverDir, 'loomcraft.server.json'), JSON.stringify({ enabled: true }, null, 2));
  writeFile(path.join(paths.serverDir, 'index.js'), getDefaultServerEntryTemplate());

  writeFile(
    path.join(paths.appDir, 'package.json'),
    JSON.stringify(
      {
        name: input.appId.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
        private: true,
        version: '0.1.0',
        type: 'module',
        scripts: {
          dev: 'vite',
          build: 'vite build',
        },
        devDependencies: {
          vite: '^6.0.0',
        },
      },
      null,
      2,
    ),
  );

  writeFile(
    path.join(paths.appDir, 'vite.config.js'),
    `import { defineConfig } from 'vite';\n\nexport default defineConfig({\n  base: './',\n  build: {\n    outDir: '../dist',\n    emptyOutDir: true,\n  },\n});\n`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'loom-game-sdk.js'),
    `export const GAME_APP_ID = '${input.appId}';
export const GAME_API_PREFIX = '${apiPrefix}';

let audioCtx = null;

function ensureAudioCtx() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playSfx(kind = 'score') {
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);

  if (kind === 'click') {
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(780, now + 0.06);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.start(now);
    osc.stop(now + 0.08);
  } else if (kind === 'hit' || kind === 'gameover') {
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(kind === 'gameover' ? 240 : 180, now);
    osc.frequency.exponentialRampToValueAtTime(60, now + (kind === 'gameover' ? 0.35 : 0.14));
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (kind === 'gameover' ? 0.38 : 0.16));
    osc.start(now);
    osc.stop(now + (kind === 'gameover' ? 0.4 : 0.18));
  } else if (kind === 'levelup') {
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(523.25, now);
    osc.frequency.setValueAtTime(659.25, now + 0.08);
    osc.frequency.setValueAtTime(783.99, now + 0.16);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.start(now);
    osc.stop(now + 0.34);
  } else {
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(990, now + 0.09);
    gain.gain.setValueAtTime(0.1, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.start(now);
    osc.stop(now + 0.12);
  }
}

export function fitHiDpiCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { width: w, height: h, dpr, ctx };
}

export async function getPlayer() {
  const res = await fetch(GAME_API_PREFIX + '/sdk/me');
  return res.ok ? res.json() : null;
}

export async function getLeaderboard(limit = 20) {
  const res = await fetch(GAME_API_PREFIX + '/sdk/leaderboard?limit=' + encodeURIComponent(limit));
  return res.ok ? res.json() : { data: [] };
}

export async function submitScore(score, playerName = '', meta = {}) {
  const res = await fetch(GAME_API_PREFIX + '/sdk/leaderboard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ score, player_name: playerName, meta }),
  });
  return res.ok ? res.json() : null;
}

export async function loadSave() {
  const res = await fetch(GAME_API_PREFIX + '/sdk/save');
  return res.ok ? res.json() : null;
}

export async function writeSave(data) {
  const res = await fetch(GAME_API_PREFIX + '/sdk/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data }),
  });
  return res.ok ? res.json() : null;
}
`,
  );

  const gameHtml = buildPlayableStarterGameHtml({
    appId: input.appId,
    displayName,
    prompt,
    apiPrefix,
  });

  writeFile(path.join(paths.appDir, 'index.html'), gameHtml);
  writeFile(path.join(paths.distDir, 'index.html'), gameHtml);
  return paths;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildPlayableStarterGameHtml(params: {
  appId: string;
  displayName: string;
  prompt: string;
  apiPrefix: string;
}): string {
  const title = escapeHtml(params.displayName);
  const subtitle = escapeHtml(params.prompt.slice(0, 80));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>${title} · 织机智造小游戏</title>
  <style>
    * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: radial-gradient(circle at top, #1e293b 0%, #090d16 75%); color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
    .shell { display: flex; flex-direction: column; height: 100%; max-width: 520px; margin: 0 auto; padding: 12px; gap: 10px; }
    .hud { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-radius: 14px; background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(148, 163, 184, 0.18); backdrop-filter: blur(10px); }
    .hud-title { font-weight: 700; font-size: 15px; color: #e2e8f0; }
    .hud-score { font-size: 18px; font-weight: 800; color: #38bdf8; }
    .stage { position: relative; flex: 1; border-radius: 18px; overflow: hidden; border: 1px solid rgba(99, 102, 241, 0.35); background: #050814; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45); }
    canvas { width: 100%; height: 100%; display: block; touch-action: none; }
    .overlay { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; padding: 24px; text-align: center; background: rgba(5, 8, 20, 0.78); backdrop-filter: blur(8px); }
    .overlay.hidden { display: none; }
    .badge { padding: 4px 12px; border-radius: 999px; font-size: 12px; color: #a5b4fc; background: rgba(99, 102, 241, 0.2); border: 1px solid rgba(99, 102, 241, 0.38); }
    .btn { border: none; border-radius: 12px; padding: 12px 28px; font-size: 15px; font-weight: 700; color: #fff; background: linear-gradient(135deg, #4f46e5, #06b6d4); cursor: pointer; box-shadow: 0 8px 24px rgba(79, 70, 229, 0.45); }
    .btn:active { transform: scale(0.97); }
    .board { width: 100%; max-width: 320px; text-align: left; background: rgba(15, 23, 42, 0.85); border-radius: 12px; padding: 10px 14px; border: 1px solid rgba(148, 163, 184, 0.16); font-size: 13px; }
    .board-row { display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px dashed rgba(148, 163, 184, 0.14); }
    .board-row:last-child { border-bottom: none; }
    .tip { font-size: 12px; color: #94a3b8; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="hud">
      <div>
        <div class="hud-title">${title}</div>
        <div class="tip" id="playerLabel">ID: ${escapeHtml(params.appId)} · 织机智造小游戏基座</div>
      </div>
      <div class="hud-score">得分 <span id="scoreVal">0</span></div>
    </div>
    <div class="stage">
      <canvas id="gameCanvas"></canvas>
      <div class="overlay" id="menuOverlay">
        <div class="badge">织机智造 · AI 定制开发中（基座可先试玩）</div>
        <h2 style="margin: 0; font-size: 23px;">${title}</h2>
        <p style="margin: 0; font-size: 12.5px; color: #cbd5e1; max-width: 300px; line-height: 1.55;">${subtitle}</p>
        <div id="finalText" style="font-size: 15px; font-weight: 700; color: #38bdf8; display: none;"></div>
        <button class="btn" id="startBtn">开始挑战</button>
        <div class="board" id="leaderboardBox">
          <div style="font-weight: 700; margin-bottom: 6px; color: #e2e8f0; display: flex; align-items: center; gap: 6px;">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>
            <span>实时排行榜</span>
          </div>
          <div id="leaderboardList" class="tip">正在加载排行榜...</div>
        </div>
        <div class="tip">操作：左右滑动屏幕 / 键盘 ← → 或 A D 移动，收集星光能量，躲避陨石！</div>
      </div>
    </div>
  </div>
  <script>
    const API_BASE = '${params.apiPrefix}';
    const canvas = document.getElementById('gameCanvas');
    const ctx = canvas.getContext('2d');
    const scoreEl = document.getElementById('scoreVal');
    const overlay = document.getElementById('menuOverlay');
    const startBtn = document.getElementById('startBtn');
    const finalText = document.getElementById('finalText');
    const leaderboardList = document.getElementById('leaderboardList');
    const playerLabel = document.getElementById('playerLabel');

    let W = 360, H = 560;
    function resize() {
      const rect = canvas.parentElement.getBoundingClientRect();
      W = Math.max(280, rect.width);
      H = Math.max(360, rect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    window.addEventListener('resize', resize);
    resize();

    let running = false, score = 0, speed = 2.6, frame = 0;
    let player = { x: W / 2, y: H - 64, r: 18, targetX: W / 2 };
    let items = [], stars = Array.from({ length: 48 }, () => ({ x: Math.random() * W, y: Math.random() * H, s: Math.random() * 2 + 0.5 }));
    let keys = { left: false, right: false };
    let currentPlayer = { playerName: '织机挑战者' };

    async function loadMe() {
      try {
        const r = await fetch(API_BASE + '/sdk/me');
        const j = await r.json();
        if (j && j.data && j.data.playerName) {
          currentPlayer = j.data;
          playerLabel.textContent = '玩家：' + currentPlayer.playerName;
        }
      } catch {}
    }

    async function loadLeaderboard() {
      try {
        const r = await fetch(API_BASE + '/sdk/leaderboard?limit=5');
        const j = await r.json();
        const list = (j && j.data && j.data.items) || [];
        if (!list.length) {
          leaderboardList.innerHTML = '<div class="tip">暂无成绩，快来夺得榜首！</div>';
          return;
        }
        leaderboardList.innerHTML = list.map((item, idx) =>
          '<div class="board-row"><span>#' + (idx + 1) + ' ' + String(item.playerName || '玩家').replace(/</g, '&lt;') + '</span><strong style="color:#38bdf8">' + item.score + '</strong></div>'
        ).join('');
      } catch {
        leaderboardList.innerHTML = '<div class="tip">排行榜暂不可用</div>';
      }
    }

    async function submitScore(finalScore) {
      if (finalScore <= 0) return;
      try {
        await fetch(API_BASE + '/sdk/leaderboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ score: finalScore, player_name: currentPlayer.playerName })
        });
      } catch {}
      await loadLeaderboard();
    }

    function startGame() {
      resize();
      running = true;
      score = 0;
      speed = 2.8;
      frame = 0;
      items = [];
      player = { x: W / 2, y: H - 64, r: 18, targetX: W / 2 };
      scoreEl.textContent = '0';
      overlay.classList.add('hidden');
      requestAnimationFrame(loop);
    }

    function gameOver() {
      running = false;
      finalText.style.display = 'block';
      finalText.textContent = '本局得分：' + score + ' 分';
      startBtn.textContent = '再来一局';
      overlay.classList.remove('hidden');
      submitScore(score);
    }

    function loop() {
      if (!running) return;
      frame++;
      speed = Math.min(7.5, 2.8 + frame * 0.0015);
      if (keys.left) player.targetX -= 7;
      if (keys.right) player.targetX += 7;
      player.targetX = Math.max(player.r + 8, Math.min(W - player.r - 8, player.targetX));
      player.x += (player.targetX - player.x) * 0.25;

      if (frame % Math.max(16, Math.floor(38 - speed * 3)) === 0) {
        const isStar = Math.random() < 0.45;
        items.push({
          x: 20 + Math.random() * (W - 40),
          y: -24,
          r: isStar ? 12 : 16 + Math.random() * 8,
          vy: speed + Math.random() * 1.6,
          kind: isStar ? 'star' : 'meteor'
        });
      }

      ctx.fillStyle = '#050814';
      ctx.fillRect(0, 0, W, H);

      ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
      for (const st of stars) {
        st.y += st.s * 0.9;
        if (st.y > H) { st.y = 0; st.x = Math.random() * W; }
        ctx.fillRect(st.x, st.y, st.s, st.s);
      }

      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        it.y += it.vy;
        const dx = it.x - player.x, dy = it.y - player.y;
        const dist = Math.hypot(dx, dy);
        if (dist < it.r + player.r - 3) {
          if (it.kind === 'star') {
            score += 20;
            scoreEl.textContent = String(score);
            items.splice(i, 1);
            continue;
          } else {
            return gameOver();
          }
        }
        if (it.y > H + 40) {
          if (it.kind === 'meteor') { score += 2; scoreEl.textContent = String(score); }
          items.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        if (it.kind === 'star') {
          ctx.fillStyle = '#38bdf8';
          ctx.shadowColor = '#38bdf8';
          ctx.shadowBlur = 14;
          ctx.arc(it.x, it.y, it.r, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = '#f43f5e';
          ctx.shadowColor = '#f43f5e';
          ctx.shadowBlur = 12;
          ctx.arc(it.x, it.y, it.r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.shadowBlur = 0;
      }

      // Draw LoomCraft ship
      ctx.save();
      ctx.translate(player.x, player.y);
      ctx.fillStyle = '#818cf8';
      ctx.shadowColor = '#6366f1';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.moveTo(0, -player.r - 4);
      ctx.lineTo(player.r, player.r);
      ctx.lineTo(0, player.r - 6);
      ctx.lineTo(-player.r, player.r);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      requestAnimationFrame(loop);
    }

    canvas.addEventListener('pointerdown', e => {
      const rect = canvas.getBoundingClientRect();
      player.targetX = e.clientX - rect.left;
    });
    canvas.addEventListener('pointermove', e => {
      if (e.buttons > 0 || e.pointerType === 'touch') {
        const rect = canvas.getBoundingClientRect();
        player.targetX = e.clientX - rect.left;
      }
    });
    window.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') keys.left = true;
      if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') keys.right = true;
    });
    window.addEventListener('keyup', e => {
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') keys.left = false;
      if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') keys.right = false;
    });
    startBtn.addEventListener('click', startGame);
    loadMe();
    loadLeaderboard();
  </script>
</body>
</html>`;
}
