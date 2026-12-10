import fs from 'node:fs';
import path from 'node:path';
import { ensureProjectSkeleton, type MiniprogramProjectPaths } from './storage.js';

export interface SlidesTemplateInput {
  appId: string;
  name?: string;
  prompt?: string;
  notes?: string;
  templateName?: string;
}

function writeFile(target: string, content: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildStarterDeck(displayName: string, prompt: string): Record<string, unknown> {
  return {
    title: displayName,
    subtitle: prompt.slice(0, 90) || '由织机智造 LoomSlides 引擎生成的交互式演讲文稿',
    author: '织机智造 · LoomCraft AI',
    theme: 'dark',
    slides: [
      {
        id: 's1',
        layout: 'cover',
        kicker: 'LOOMCRAFT AI · INTERACTIVE KEYNOTE',
        title: displayName,
        subtitle: prompt.slice(0, 120) || '对话即创作，所见即交付的新一代交互式演讲文稿',
        tags: ['交互活图表', '手机扫码遥控', '一键导出 PPTX', '直链在线演讲'],
        notes: '开场致意，简要介绍本次演讲主题与核心价值。',
      },
      {
        id: 's2',
        layout: 'agenda',
        kicker: '01 · 议程总览',
        title: '核心内容与演进路线',
        items: [
          { num: '01', title: '业务背景与核心痛点', desc: '明确目标场景、现状瓶颈与破局机会' },
          { num: '02', title: '核心指标与数据洞察', desc: '通过动态图表直观看清增长与效率曲线' },
          { num: '03', title: '方案架构与关键对比', desc: '对比传统方案与智能新范式的代际优势' },
          { num: '04', title: '落地节奏与行动计划', desc: '分阶段里程碑与可量化交付成果' },
        ],
        notes: '用 30 秒带听众建立全局结构预期。',
      },
      {
        id: 's3',
        layout: 'kpi-grid',
        kicker: '02 · 核心成效',
        title: '关键业务指标一览',
        kpis: [
          { label: '交付效率提升', value: '4.2x', delta: '+320%', accent: 'cyan' },
          { label: '自动化覆盖率', value: '94.6%', delta: '+28.4%', accent: 'indigo' },
          { label: '综合成本降幅', value: '62%', delta: '-62.0%', accent: 'emerald' },
          { label: '用户满意度', value: '98.5%', delta: '+14.2%', accent: 'amber' },
        ],
        bullets: [
          '端到端自动化链路显著压缩重复性研发与汇报耗时',
          '数据实时驱动，所有指标与图表均可在线交互探索',
        ],
        notes: '重点强调效率与成本两项最具说服力的量化数据。',
      },
      {
        id: 's4',
        layout: 'chart-split',
        kicker: '03 · 数据趋势',
        title: '季度增长与效能对比分析',
        bullets: [
          '新方案上线后第 2 季度起产出曲线呈指数级爬升',
          '自动化校验门禁将返工率压低至 3% 以内',
          '支持演讲现场鼠标悬停查看任意月份明细数值',
        ],
        chart: {
          type: 'bar-line',
          categories: ['Q1', 'Q2', 'Q3', 'Q4'],
          barName: '交付产出',
          barData: [42, 78, 126, 184],
          lineName: '达标率(%)',
          lineData: [76, 85, 93, 98],
        },
        notes: '可移动鼠标到柱状图与折线图上展示实时交互 Tooltip。',
      },
      {
        id: 's5',
        layout: 'two-column',
        kicker: '04 · 方案对比',
        title: '传统模式 vs 智造新范式',
        leftTitle: '传统人工流程',
        leftBadge: '痛点现状',
        leftItems: [
          '多工具割裂，文档、图表与演示稿反复搬运',
          '静态截图无法交互，现场提问难以展开细看',
          '每次改需求都需全量重做，迭代周期按周计',
        ],
        rightTitle: '织机智造新范式',
        rightBadge: '核心优势',
        rightItems: [
          '一句话或 PRD 云文档直出活图表交互式 PPT',
          '发布即得直链 + 手机扫码遥控翻页与演讲备注',
          '预览区点选任意元素秒级精修，一键导出 PPTX',
        ],
        notes: '通过左右对比突出平台化、自动化和可交互的差异化优势。',
      },
      {
        id: 's6',
        layout: 'timeline',
        kicker: '05 · 落地路线',
        title: '三阶段推进里程碑',
        steps: [
          { phase: '阶段一', title: '快速试点验证', desc: '1 周内完成核心场景原型搭建与内部评审' },
          { phase: '阶段二', title: '全链路规模化', desc: '打通团队知识库、数据大屏与多端分发体系' },
          { phase: '阶段三', title: '生态闭环复制', desc: '沉淀标准模板与专属智能体，实现持续复用' },
        ],
        notes: '收束到具体可落地的节奏与下一步行动号召。',
      },
      {
        id: 's7',
        layout: 'closing',
        kicker: 'THANK YOU · Q&A',
        title: '感谢聆听 · 欢迎交流',
        subtitle: `${displayName} · 织机智造 LoomSlides 交互式演讲`,
        notes: '结束语并开放现场提问环节。',
      },
    ],
  };
}

export function initializeSlidesTemplate(input: SlidesTemplateInput): MiniprogramProjectPaths {
  const paths = ensureProjectSkeleton(input.appId);
  const displayName = (input.name || input.appId).trim();
  const prompt = (input.prompt || '交互式演讲 PPT').trim();
  const notes = (input.notes || '无').trim();
  const templateName = input.templateName || 'loom-slides';
  const apiPrefix = `/api/slides/${input.appId}`;

  const starterDeck = buildStarterDeck(displayName, prompt);
  const serializedDeck = JSON.stringify(starterDeck, null, 2);

  writeFile(
    paths.readmePath,
    `# ${displayName}（AI 交互式演讲 PPT）

由「织机智造 AI 智能体创作平台」LoomSlides 引擎初始化的交互式演讲文稿项目。

## 项目信息
- App ID: \`${input.appId}\`
- 类型: 交互式演讲 PPT（Slides）
- 模板基座: \`${templateName}\`（Vue 3 + ECharts 5 + PptxGenJS + 手机无线遥控）
- 公开访问路径: \`/slides/${input.appId}/\`
- 手机遥控链接: \`/slides/${input.appId}/?remote=1\`
- 自定义接口前缀: \`${apiPrefix}/*\`

## 演讲需求
${prompt}

## 备注
${notes}
`,
  );

  writeFile(
    path.join(paths.docsDir, 'requirement.md'),
    `# 交互式演讲 PPT 设计说明：${displayName}\n\n## 核心需求\n${prompt}\n\n## 关键能力\n- 支持 cover / agenda / kpi-grid / chart-split / two-column / timeline / closing 7 大高颜值版式\n- 内置 ECharts 活图表、键盘翻页（←/→/Space）、网格总览（G）、全屏演讲（F）、演讲者备注（N）\n- 支持手机扫码遥控翻页（同步查看当前页备注）\n- 支持一键离线导出 PowerPoint \`.pptx\` 与打印 PDF\n`,
  );

  writeFile(path.join(paths.dataDir, 'slides.json'), serializedDeck);
  writeFile(path.join(paths.appDir, 'src', 'data', 'slides.json'), serializedDeck);

  // Worker backend: live phone remote-control state sync + deck API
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
  writeFile(
    path.join(paths.serverDir, 'index.js'),
    `import fs from 'node:fs';
import path from 'node:path';

const ROOM_TTL_MS = 4 * 60 * 60 * 1000;
const remoteRooms = new Map();

function sanitizeId(raw, fallback = '') {
  const s = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return s || fallback;
}

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.rawBody === 'string' && req.rawBody.trim()) {
    try {
      const parsed = JSON.parse(req.rawBody);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // ignore malformed body
    }
  }
  return {};
}

function pruneExpiredRooms() {
  const now = Date.now();
  for (const [key, room] of remoteRooms.entries()) {
    if (now - (room.updatedAt || room.createdAt || 0) > ROOM_TTL_MS) {
      remoteRooms.delete(key);
    }
  }
}

function ensureHostRoom(roomKey, hostId, init = {}) {
  pruneExpiredRooms();
  let room = remoteRooms.get(roomKey);
  const now = Date.now();
  if (!room) {
    room = {
      room: roomKey,
      hostId: hostId || null,
      hostClosed: false,
      hostLastSeenAt: now,
      index: Math.max(0, Math.floor(Number(init.index) || 0)),
      total: Math.max(1, Math.floor(Number(init.total) || 1)),
      seq: 0,
      controllerId: null,
      controllerLabel: '',
      controllerConnectedAt: 0,
      controllerLastSeenAt: 0,
      revokedControllers: new Set(),
      createdAt: now,
      updatedAt: now,
    };
    remoteRooms.set(roomKey, room);
  } else {
    if (!room.hostId && hostId) room.hostId = hostId;
    room.hostClosed = false;
    room.hostLastSeenAt = now;
    if (typeof init.total === 'number' && init.total > 0) {
      room.total = Math.max(1, Math.floor(init.total));
    }
    if (typeof init.index === 'number' && room.seq === 0) {
      room.index = Math.max(0, Math.min(room.total - 1, Math.floor(init.index)));
    }
  }
  return room;
}

function roomSnapshot(room) {
  return {
    room: room.room,
    index: room.index,
    total: room.total,
    seq: room.seq,
    updatedAt: room.updatedAt,
    remoteConnected: Boolean(room.controllerId),
    controllerLabel: room.controllerLabel || '',
    controllerConnectedAt: room.controllerConnectedAt || 0,
  };
}

function remoteAccessError(room, controllerId) {
  if (!room || room.hostClosed) {
    return {
      status: 404,
      body: {
        ok: false,
        code: 'HOST_OFFLINE',
        hostOffline: true,
        message: '未检测到对应的被控预览页（可能已关闭或已刷新），请重新扫描预览页中的二维码。',
      },
    };
  }
  if (!controllerId) {
    return {
      status: 400,
      body: {
        ok: false,
        code: 'INVALID_CONTROLLER',
        message: '遥控器标识无效，请重新扫码连接。',
      },
    };
  }
  if (room.controllerId === controllerId) return null;
  if (room.revokedControllers.has(controllerId)) {
    return {
      status: 403,
      body: {
        ok: false,
        code: 'REMOTE_DISCONNECTED',
        revoked: true,
        message: '当前遥控连接已被被控页断开，请重新扫描被控页二维码。',
      },
    };
  }
  if (room.controllerId) {
    return {
      status: 409,
      body: {
        ok: false,
        code: 'REMOTE_OCCUPIED',
        occupied: true,
        controllerLabel: room.controllerLabel || '其他遥控设备',
        connectedAt: room.controllerConnectedAt || 0,
        message: '扫码遥控已有连接，请在被控页断开当前遥控后重新扫码。',
      },
    };
  }
  return {
    status: 403,
    body: {
      ok: false,
      code: 'REMOTE_NOT_CONNECTED',
      revoked: true,
      message: '遥控连接尚未建立或已断开，请重新扫码连接。',
    },
  };
}

export async function handle(req, ctx) {
  const reqPath = req.path || '/';
  const method = req.method || 'GET';

  if (reqPath === '/health') {
    return { status: 200, body: { ok: true, kind: 'slides', appId: ctx.appId, rooms: remoteRooms.size } };
  }
  if (reqPath === '/deck' && method === 'GET') {
    const filePath = path.join(ctx.dataDir, 'slides.json');
    if (fs.existsSync(filePath)) {
      return { status: 200, body: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
    }
    return { status: 404, body: { error: 'slides.json not found' } };
  }

  if (reqPath === '/remote/host/init' && method === 'POST') {
    const body = parseBody(req);
    const roomKey = sanitizeId(body.room || req.query?.room);
    const hostId = sanitizeId(body.hostId);
    if (!roomKey) return { status: 400, body: { ok: false, error: 'room is required' } };
    const room = ensureHostRoom(roomKey, hostId, { index: body.index, total: body.total });
    return { status: 200, body: { ok: true, ...roomSnapshot(room) } };
  }

  if (reqPath === '/remote/host/close' && method === 'POST') {
    const body = parseBody(req);
    const roomKey = sanitizeId(body.room || req.query?.room);
    const hostId = sanitizeId(body.hostId);
    const room = remoteRooms.get(roomKey);
    if (room && (!hostId || !room.hostId || room.hostId === hostId)) {
      if (room.controllerId) room.revokedControllers.add(room.controllerId);
      room.controllerId = null;
      room.controllerLabel = '';
      room.controllerConnectedAt = 0;
      room.hostClosed = true;
      room.updatedAt = Date.now();
    }
    return { status: 200, body: { ok: true } };
  }

  if (reqPath === '/remote/connect' && method === 'POST') {
    pruneExpiredRooms();
    const body = parseBody(req);
    const roomKey = sanitizeId(body.room || req.query?.room);
    const controllerId = sanitizeId(body.controllerId);
    const label = String(body.label || '移动设备').trim().slice(0, 32) || '移动设备';
    if (!roomKey) {
      return {
        status: 400,
        body: { ok: false, code: 'MISSING_ROOM', hostOffline: true, message: '未指定被控预览页，请扫描预览页中的专属二维码。' },
      };
    }
    const room = remoteRooms.get(roomKey);
    if (!room || room.hostClosed) {
      return {
        status: 404,
        body: {
          ok: false,
          code: 'HOST_OFFLINE',
          hostOffline: true,
          message: '未检测到对应的被控预览页（可能已关闭或已刷新），请重新扫描预览页中的二维码。',
        },
      };
    }
    if (!controllerId) {
      return { status: 400, body: { ok: false, code: 'INVALID_CONTROLLER', message: '遥控器标识无效，请重试。' } };
    }
    if (room.controllerId && room.controllerId !== controllerId) {
      return {
        status: 409,
        body: {
          ok: false,
          code: 'REMOTE_OCCUPIED',
          occupied: true,
          controllerLabel: room.controllerLabel || '其他遥控设备',
          connectedAt: room.controllerConnectedAt || 0,
          message: '扫码遥控已有连接，请在被控页断开当前遥控后重新扫码。',
        },
      };
    }
    const now = Date.now();
    room.revokedControllers.delete(controllerId);
    room.controllerId = controllerId;
    room.controllerLabel = label;
    if (!room.controllerConnectedAt) room.controllerConnectedAt = now;
    room.controllerLastSeenAt = now;
    room.updatedAt = now;
    return { status: 200, body: { ok: true, connected: true, ...roomSnapshot(room) } };
  }

  if (reqPath === '/remote/disconnect' && method === 'POST') {
    const body = parseBody(req);
    const roomKey = sanitizeId(body.room || req.query?.room);
    const role = String(body.role || 'host');
    const hostId = sanitizeId(body.hostId);
    const controllerId = sanitizeId(body.controllerId);
    const room = remoteRooms.get(roomKey);
    if (!room) return { status: 200, body: { ok: true, remoteConnected: false } };
    if (role === 'host') {
      if (!room.hostId || !hostId || room.hostId === hostId) {
        if (room.controllerId) room.revokedControllers.add(room.controllerId);
        room.controllerId = null;
        room.controllerLabel = '';
        room.controllerConnectedAt = 0;
        room.controllerLastSeenAt = 0;
        room.updatedAt = Date.now();
      }
      return { status: 200, body: { ok: true, ...roomSnapshot(room) } };
    }
    if (role === 'remote' && controllerId && room.controllerId === controllerId) {
      room.controllerId = null;
      room.controllerLabel = '';
      room.controllerConnectedAt = 0;
      room.controllerLastSeenAt = 0;
      room.updatedAt = Date.now();
    }
    return { status: 200, body: { ok: true, ...roomSnapshot(room) } };
  }

  if (reqPath === '/remote/state' && method === 'GET') {
    pruneExpiredRooms();
    const roomKey = sanitizeId(req.query?.room);
    const role = String(req.query?.role || 'host');
    if (!roomKey) {
      return { status: 400, body: { ok: false, code: 'MISSING_ROOM', message: 'room is required' } };
    }
    if (role === 'remote') {
      const controllerId = sanitizeId(req.query?.controllerId);
      const room = remoteRooms.get(roomKey);
      const err = remoteAccessError(room, controllerId);
      if (err) return err;
      room.controllerLastSeenAt = Date.now();
      return { status: 200, body: { ok: true, ...roomSnapshot(room) } };
    }
    const hostId = sanitizeId(req.query?.hostId);
    const room = ensureHostRoom(roomKey, hostId, {
      index: req.query?.index !== undefined ? Number(req.query.index) : undefined,
      total: req.query?.total !== undefined ? Number(req.query.total) : undefined,
    });
    return { status: 200, body: { ok: true, ...roomSnapshot(room) } };
  }

  if (reqPath === '/remote/cmd' && method === 'POST') {
    pruneExpiredRooms();
    const body = parseBody(req);
    const roomKey = sanitizeId(body.room || req.query?.room);
    const role = String(body.role || 'host');
    if (!roomKey) {
      return { status: 400, body: { ok: false, code: 'MISSING_ROOM', message: 'room is required' } };
    }
    let room;
    if (role === 'remote') {
      const controllerId = sanitizeId(body.controllerId);
      room = remoteRooms.get(roomKey);
      const err = remoteAccessError(room, controllerId);
      if (err) return err;
      room.controllerLastSeenAt = Date.now();
    } else {
      const hostId = sanitizeId(body.hostId);
      room = ensureHostRoom(roomKey, hostId, { index: body.index, total: body.total });
    }
    if (typeof body.total === 'number' && body.total > 0) {
      room.total = Math.max(1, Math.floor(body.total));
    }
    if (body.action === 'next') {
      room.index = Math.min(room.total - 1, room.index + 1);
    } else if (body.action === 'prev') {
      room.index = Math.max(0, room.index - 1);
    } else if (body.action === 'reset') {
      room.index = 0;
    } else if (typeof body.index === 'number') {
      room.index = Math.max(0, Math.min(room.total - 1, Math.floor(body.index)));
    }
    room.seq += 1;
    room.updatedAt = Date.now();
    return { status: 200, body: { ok: true, ...roomSnapshot(room) } };
  }

  return { status: 404, body: { error: 'Not found', path: reqPath } };
}
`,
  );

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
        dependencies: {
          vue: '^3.5.13',
          echarts: '^5.6.0',
          pptxgenjs: '^3.12.0',
        },
        devDependencies: {
          '@vitejs/plugin-vue': '^5.2.1',
          vite: '^6.0.0',
        },
      },
      null,
      2,
    ),
  );

  writeFile(
    path.join(paths.appDir, 'vite.config.js'),
    `import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
});
`,
  );

  writeFile(
    path.join(paths.appDir, 'index.html'),
    `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(displayName)} · 织机智造演讲 PPT</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'main.js'),
    `import { createApp } from 'vue';
import App from './App.vue';

createApp(App).mount('#app');
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'utils', 'pptxExport.js'),
    `import PptxGenJS from 'pptxgenjs';

export async function exportDeckToPptx(deck) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = deck.title || 'LoomSlides Presentation';
  pptx.author = deck.author || '织机智造 LoomCraft AI';

  const isLight = deck.theme === 'light';
  const bg = isLight ? 'F8FAFC' : '070E20';
  const cardBg = isLight ? 'FFFFFF' : '111C38';
  const fg = isLight ? '0F172A' : 'F8FAFC';
  const muted = isLight ? '475569' : '94A3B8';
  const accent = '38BDF8';
  const indigo = '6366F1';

  for (const s of deck.slides || []) {
    const slide = pptx.addSlide();
    slide.background = { color: bg };
    if (s.notes) slide.addNotes(String(s.notes));

    if (s.kicker) {
      slide.addText(String(s.kicker), {
        x: 0.7, y: 0.45, w: 11.8, h: 0.35,
        fontSize: 12, bold: true, color: accent,
      });
    }

    if (s.layout === 'cover' || s.layout === 'closing') {
      slide.addText(String(s.title || ''), {
        x: 0.9, y: 2.0, w: 11.5, h: 1.4,
        fontSize: 40, bold: true, color: fg, align: 'center',
      });
      if (s.subtitle) {
        slide.addText(String(s.subtitle), {
          x: 1.4, y: 3.55, w: 10.5, h: 0.9,
          fontSize: 18, color: muted, align: 'center',
        });
      }
      if (Array.isArray(s.tags) && s.tags.length) {
        slide.addText(s.tags.join('   ·   '), {
          x: 1.2, y: 4.85, w: 10.9, h: 0.5,
          fontSize: 13, bold: true, color: accent, align: 'center',
        });
      }
      continue;
    }

    slide.addText(String(s.title || ''), {
      x: 0.7, y: 0.82, w: 11.8, h: 0.7,
      fontSize: 28, bold: true, color: fg,
    });

    if (s.layout === 'agenda' && Array.isArray(s.items)) {
      s.items.slice(0, 4).forEach((item, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const x = 0.7 + col * 6.1;
        const y = 1.85 + row * 2.25;
        slide.addShape(pptx.ShapeType.roundRect, { x, y, w: 5.75, h: 1.95, fill: { color: cardBg }, line: { color: indigo, width: 1 } });
        slide.addText(String(item.num || '0' + (idx + 1)), { x: x + 0.25, y: y + 0.2, w: 0.8, h: 0.4, fontSize: 14, bold: true, color: accent });
        slide.addText(String(item.title || ''), { x: x + 0.25, y: y + 0.62, w: 5.2, h: 0.45, fontSize: 18, bold: true, color: fg });
        slide.addText(String(item.desc || ''), { x: x + 0.25, y: y + 1.12, w: 5.2, h: 0.65, fontSize: 13, color: muted });
      });
    } else if (s.layout === 'kpi-grid' && Array.isArray(s.kpis)) {
      s.kpis.slice(0, 4).forEach((k, idx) => {
        const x = 0.7 + idx * 3.05;
        slide.addShape(pptx.ShapeType.roundRect, { x, y: 1.85, w: 2.8, h: 2.1, fill: { color: cardBg }, line: { color: accent, width: 1 } });
        slide.addText(String(k.label || ''), { x: x + 0.2, y: 2.05, w: 2.4, h: 0.35, fontSize: 12, color: muted });
        slide.addText(String(k.value || ''), { x: x + 0.2, y: 2.5, w: 2.4, h: 0.7, fontSize: 30, bold: true, color: accent });
        slide.addText(String(k.delta || ''), { x: x + 0.2, y: 3.3, w: 2.4, h: 0.35, fontSize: 13, bold: true, color: '34D399' });
      });
      if (Array.isArray(s.bullets) && s.bullets.length) {
        slide.addText(
          s.bullets.map((b) => ({ text: String(b), options: { bullet: true, breakLine: true } })),
          { x: 0.8, y: 4.35, w: 11.6, h: 2.2, fontSize: 15, color: fg },
        );
      }
    } else if (s.layout === 'two-column') {
      slide.addShape(pptx.ShapeType.roundRect, { x: 0.7, y: 1.85, w: 5.75, h: 4.7, fill: { color: cardBg }, line: { color: '475569', width: 1 } });
      slide.addText(String(s.leftTitle || '现状'), { x: 1.0, y: 2.1, w: 5.1, h: 0.45, fontSize: 20, bold: true, color: fg });
      slide.addText(
        (s.leftItems || []).map((b) => ({ text: String(b), options: { bullet: true, breakLine: true } })),
        { x: 1.0, y: 2.75, w: 5.1, h: 3.5, fontSize: 14, color: muted },
      );

      slide.addShape(pptx.ShapeType.roundRect, { x: 6.85, y: 1.85, w: 5.75, h: 4.7, fill: { color: cardBg }, line: { color: accent, width: 1.5 } });
      slide.addText(String(s.rightTitle || '方案'), { x: 7.15, y: 2.1, w: 5.1, h: 0.45, fontSize: 20, bold: true, color: accent });
      slide.addText(
        (s.rightItems || []).map((b) => ({ text: String(b), options: { bullet: true, breakLine: true } })),
        { x: 7.15, y: 2.75, w: 5.1, h: 3.5, fontSize: 14, color: fg },
      );
    } else if (s.layout === 'timeline' && Array.isArray(s.steps)) {
      const count = Math.min(4, s.steps.length);
      const w = (11.9 - (count - 1) * 0.3) / Math.max(1, count);
      s.steps.slice(0, 4).forEach((st, idx) => {
        const x = 0.7 + idx * (w + 0.3);
        slide.addShape(pptx.ShapeType.roundRect, { x, y: 2.2, w, h: 3.6, fill: { color: cardBg }, line: { color: indigo, width: 1 } });
        slide.addText(String(st.phase || ''), { x: x + 0.2, y: 2.45, w: w - 0.4, h: 0.35, fontSize: 12, bold: true, color: accent });
        slide.addText(String(st.title || ''), { x: x + 0.2, y: 2.95, w: w - 0.4, h: 0.5, fontSize: 18, bold: true, color: fg });
        slide.addText(String(st.desc || ''), { x: x + 0.2, y: 3.6, w: w - 0.4, h: 1.8, fontSize: 13, color: muted });
      });
    } else {
      const bullets = Array.isArray(s.bullets) ? s.bullets : [];
      if (bullets.length) {
        slide.addText(
          bullets.map((b) => ({ text: String(b), options: { bullet: true, breakLine: true } })),
          { x: 0.8, y: 1.9, w: 11.5, h: 4.5, fontSize: 16, color: fg },
        );
      }
    }
  }

  const safeName = String(deck.title || 'loomcraft-slides').replace(/[\\/:*?"<>|]+/g, '_');
  await pptx.writeFile({ fileName: safeName + '.pptx' });
}
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'utils', 'qrcode.js'),
    `// 轻量离线 QR 码生成器（Byte 模式 / 纠错等级 L / 版本 1-6，纯前端 SVG 输出）
const VERSIONS = {
  1: { total: 26, data: 19, ec: 7, blocks: 1, align: [] },
  2: { total: 44, data: 34, ec: 10, blocks: 1, align: [6, 18] },
  3: { total: 70, data: 55, ec: 15, blocks: 1, align: [6, 22] },
  4: { total: 100, data: 80, ec: 20, blocks: 1, align: [6, 26] },
  5: { total: 134, data: 108, ec: 26, blocks: 1, align: [6, 30] },
  6: { total: 172, data: 136, ec: 36, blocks: 2, align: [6, 34] },
};

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function initGf() {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const buf = new Uint8Array(data.length + ecLen);
  buf.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const factor = buf[i];
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j += 1) {
      buf[i + j] ^= gfMul(gen[j], factor);
    }
  }
  return buf.slice(data.length);
}

function utf8Bytes(text) {
  if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
  return Array.from(Buffer.from(text, 'utf8'));
}

function buildCodewords(bytes, version) {
  const spec = VERSIONS[version];
  const capacity = spec.data;
  const bits = [];
  const pushBits = (value, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  bytes.forEach((b) => pushBits(b, 8));
  const maxBits = capacity * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminator; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const data = new Uint8Array(capacity);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    data[i / 8] = byte;
  }
  for (let i = bits.length / 8, pad = 0; i < capacity; i += 1, pad += 1) {
    data[i] = pad % 2 === 0 ? 0xec : 0x11;
  }
  const blocks = spec.blocks || 1;
  const dataPerBlock = capacity / blocks;
  const ecPerBlock = spec.ec / blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < blocks; b += 1) {
    const slice = data.slice(b * dataPerBlock, (b + 1) * dataPerBlock);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, ecPerBlock));
  }
  const out = new Uint8Array(spec.total);
  let offset = 0;
  for (let i = 0; i < dataPerBlock; i += 1) {
    for (let b = 0; b < blocks; b += 1) out[offset++] = dataBlocks[b][i];
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (let b = 0; b < blocks; b += 1) out[offset++] = ecBlocks[b][i];
  }
  return out;
}

function chooseVersion(byteLength) {
  for (let v = 1; v <= 6; v += 1) {
    if (VERSIONS[v].data * 8 >= 4 + 8 + byteLength * 8) return v;
  }
  return 0;
}

export function createQrMatrix(text) {
  const bytes = utf8Bytes(String(text || ''));
  if (!bytes.length) return null;
  const version = chooseVersion(bytes.length);
  if (!version) return null;
  const spec = VERSIONS[version];
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));

  const placeFinder = (row, col) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const dark =
          (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
          (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        modules[rr][cc] = dark;
        reserved[rr][cc] = true;
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    modules[6][i] = dark;
    reserved[6][i] = true;
    modules[i][6] = dark;
    reserved[i][6] = true;
  }

  const align = spec.align;
  for (let i = 0; i < align.length; i += 1) {
    for (let j = 0; j < align.length; j += 1) {
      const last = align.length - 1;
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      const row = align[i];
      const col = align[j];
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
          modules[row + r][col + c] = dark;
          reserved[row + r][col + c] = true;
        }
      }
    }
  }

  for (let i = 0; i <= 8; i += 1) {
    reserved[8][i] = true;
    reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }
  reserved[size - 8][8] = true;

  const codewords = buildCodewords(bytes, version);
  const bits = [];
  codewords.forEach((cw) => {
    for (let i = 7; i >= 0; i -= 1) bits.push((cw >> i) & 1);
  });

  let bitIndex = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let i = 0; i < size; i += 1) {
      const row = upward ? size - 1 - i : i;
      for (let j = 0; j < 2; j += 1) {
        const c = col - j;
        if (reserved[row][c]) continue;
        let dark = bitIndex < bits.length ? bits[bitIndex] === 1 : false;
        bitIndex += 1;
        if ((row + c) % 2 === 0) dark = !dark;
        modules[row][c] = dark;
      }
    }
    upward = !upward;
  }

  const dataBits = (0b01 << 3) | 0;
  let rem = dataBits;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const formatBits = ((dataBits << 10) | rem) ^ 0x5412;
  const getBit = (value, i) => ((value >> i) & 1) === 1;
  const setModule = (row, col, dark) => {
    modules[row][col] = dark;
    reserved[row][col] = true;
  };
  for (let i = 0; i <= 5; i += 1) setModule(i, 8, getBit(formatBits, i));
  setModule(7, 8, getBit(formatBits, 6));
  setModule(8, 8, getBit(formatBits, 7));
  setModule(8, 7, getBit(formatBits, 8));
  for (let i = 9; i < 15; i += 1) setModule(8, 14 - i, getBit(formatBits, i));
  for (let i = 0; i < 8; i += 1) setModule(8, size - 1 - i, getBit(formatBits, i));
  for (let i = 8; i < 15; i += 1) setModule(size - 15 + i, 8, getBit(formatBits, i));
  setModule(size - 8, 8, true);

  return { size, version, modules };
}

export function qrToSvg(text, options = {}) {
  const matrix = createQrMatrix(text);
  if (!matrix) return '';
  const quiet = options.quiet == null ? 3 : options.quiet;
  const total = matrix.size + quiet * 2;
  const dark = options.dark || '#0b1024';
  const light = options.light || '#ffffff';
  let cells = '';
  for (let row = 0; row < matrix.size; row += 1) {
    for (let col = 0; col < matrix.size; col += 1) {
      if (matrix.modules[row][col]) {
        cells += '<rect x="' + (col + quiet) + '" y="' + (row + quiet) + '" width="1" height="1"/>';
      }
    }
  }
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total + '">' +
    '<rect width="' + total + '" height="' + total + '" fill="' + light + '"/>' +
    '<g fill="' + dark + '">' + cells + '</g></svg>'
  );
}
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'App.vue'),
    `<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import * as echarts from 'echarts';
import starterDeck from './data/slides.json';
import { exportDeckToPptx } from './utils/pptxExport.js';
import { qrToSvg } from './utils/qrcode.js';

const APP_ID = '${input.appId}';
const API_PREFIX = '${apiPrefix}';

const deck = ref(starterDeck);
const currentIndex = ref(0);
const showGrid = ref(false);
const showNotes = ref(false);
const showRemoteModal = ref(false);
const exporting = ref(false);
const theme = ref(starterDeck.theme || 'dark');
const stageRef = ref(null);
const slideScale = ref(1);
const isFullscreen = ref(false);
const topHudVisible = ref(true);
const bottomHudVisible = ref(true);
const chartRef = ref(null);
let chartInst = null;
let stageObserver = null;
let topHudTimer = null;
let bottomHudTimer = null;
let topHudPinned = false;
let bottomHudPinned = false;
let fullscreenEnteredAt = 0;

const SLIDE_W = 1280;
const SLIDE_H = 720;

function updateStageScale() {
  const el = stageRef.value;
  if (!el) return;
  const padX = isFullscreen.value ? 0 : 28;
  const padY = isFullscreen.value ? 0 : 20;
  const availW = Math.max(320, el.clientWidth - padX);
  const availH = Math.max(180, el.clientHeight - padY);
  const ratio = Math.min(availW / SLIDE_W, availH / SLIDE_H);
  slideScale.value = Number(Math.max(0.25, ratio).toFixed(4));
}

function handleFullscreenChange() {
  isFullscreen.value = Boolean(document.fullscreenElement);
  if (isFullscreen.value) {
    fullscreenEnteredAt = Date.now();
    topHudVisible.value = false;
    bottomHudVisible.value = false;
  } else {
    topHudVisible.value = true;
    bottomHudVisible.value = true;
  }
  if (topHudTimer) clearTimeout(topHudTimer);
  if (bottomHudTimer) clearTimeout(bottomHudTimer);
  nextTick(() => {
    updateStageScale();
    chartInst?.resize();
  });
}

function scheduleHideTopHud(delay = 1400) {
  if (topHudTimer) clearTimeout(topHudTimer);
  topHudTimer = window.setTimeout(() => {
    if (isFullscreen.value && !topHudPinned && !showGrid.value && !showRemoteModal.value) {
      topHudVisible.value = false;
    }
  }, delay);
}

function scheduleHideBottomHud(delay = 1400) {
  if (bottomHudTimer) clearTimeout(bottomHudTimer);
  bottomHudTimer = window.setTimeout(() => {
    if (isFullscreen.value && !bottomHudPinned && !showGrid.value && !showRemoteModal.value) {
      bottomHudVisible.value = false;
    }
  }, delay);
}

function onStageMouseMove(e) {
  if (!isFullscreen.value) return;
  if (Date.now() - fullscreenEnteredAt < 450) return;
  const y = e?.clientY ?? -1;
  const vh = window.innerHeight || 900;
  if (y >= 0 && y <= 56) {
    topHudVisible.value = true;
    scheduleHideTopHud(1800);
  } else if (topHudVisible.value && !topHudPinned && y > 72) {
    scheduleHideTopHud(500);
  }
  if (y >= vh - 64) {
    bottomHudVisible.value = true;
    scheduleHideBottomHud(1800);
  } else if (bottomHudVisible.value && !bottomHudPinned && y < vh - 80) {
    scheduleHideBottomHud(500);
  }
}

function createRandomId(prefix) {
  try {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    return prefix + Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 10);
  } catch {
    return prefix + Math.random().toString(36).slice(2, 12);
  }
}

function detectDeviceLabel() {
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone 手机';
  if (/iPad/i.test(ua)) return 'iPad 平板';
  if (/Android/i.test(ua)) return 'Android 手机';
  if (/Macintosh|Mac OS/i.test(ua)) return 'Mac 浏览器';
  if (/Windows/i.test(ua)) return 'Windows 浏览器';
  return '移动设备';
}

const params = new URLSearchParams(window.location.search);
const isRemoteMode = params.get('remote') === '1';
// 每个被控预览页独立生成专属通道 roomId，彻底隔离多窗口/多标签页；遥控端必须从扫码链接读取对应 room
const roomId = isRemoteMode ? (params.get('room') || '').trim() : createRandomId('rm_');
const hostId = isRemoteMode ? '' : createRandomId('h_');

function resolveControllerId() {
  if (!isRemoteMode || !roomId) return '';
  const storageKey = 'loomslides_ctrl_' + APP_ID + '_' + roomId;
  try {
    const existing = window.sessionStorage?.getItem(storageKey);
    if (existing) return existing;
    const created = createRandomId('c_');
    window.sessionStorage?.setItem(storageKey, created);
    return created;
  } catch {
    return createRandomId('c_');
  }
}
const controllerId = resolveControllerId();
const deviceLabel = detectDeviceLabel();

// 被控页状态
const hostRemoteConnected = ref(false);
const hostRemoteLabel = ref('');
const hostDisconnecting = ref(false);
const copiedRemote = ref(false);

// 遥控页状态: connecting | connected | occupied | disconnected | offline | missing
const remoteStatus = ref(isRemoteMode ? (roomId ? 'connecting' : 'missing') : 'connected');
const remoteNoticeTitle = ref('');
const remoteNoticeDetail = ref('');
const remoteOccupiedBy = ref('');

let lastRemoteSeq = -1;
let pollTimer = null;

const slides = computed(() => Array.isArray(deck.value?.slides) ? deck.value.slides : []);
const activeSlide = computed(() => slides.value[currentIndex.value] || slides.value[0] || {});
const remoteUrl = computed(() => {
  const base = window.location.origin + window.location.pathname;
  return base + '?remote=1&room=' + encodeURIComponent(roomId);
});
const remoteQrSvg = computed(() => qrToSvg(remoteUrl.value, { quiet: 3, dark: '#0b1024', light: '#ffffff' }));
const shortRoomCode = computed(() => roomId.replace(/^rm_/, '').toUpperCase().slice(0, 6));

function applyRemoteError(status, data) {
  if (data?.occupied || data?.code === 'REMOTE_OCCUPIED' || status === 409) {
    remoteStatus.value = 'occupied';
    remoteOccupiedBy.value = data?.controllerLabel || '其他遥控设备';
    remoteNoticeTitle.value = '扫码遥控已有连接';
    remoteNoticeDetail.value = data?.message || '当前被控预览页已连接其他遥控设备，请在被控页断开当前遥控后重新扫码。';
    return;
  }
  if (data?.hostOffline || data?.code === 'HOST_OFFLINE' || status === 404) {
    remoteStatus.value = 'offline';
    remoteNoticeTitle.value = '被控预览页未连接';
    remoteNoticeDetail.value = data?.message || '未检测到对应的被控预览页（可能已关闭或已刷新），请重新扫描预览页二维码。';
    return;
  }
  if (data?.revoked || data?.code === 'REMOTE_DISCONNECTED' || data?.code === 'REMOTE_NOT_CONNECTED' || status === 403) {
    remoteStatus.value = 'disconnected';
    remoteNoticeTitle.value = '遥控连接已断开';
    remoteNoticeDetail.value = data?.message || '当前连接已被被控页断开，请在被控页确认后重新扫码连接。';
  }
}

async function initHostRoom() {
  if (isRemoteMode || !roomId) return;
  try {
    const res = await fetch(API_PREFIX + '/remote/host/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: roomId, hostId, index: currentIndex.value, total: slides.value.length }),
    });
    if (res.ok) {
      const data = await res.json();
      if (typeof data.seq === 'number') lastRemoteSeq = data.seq;
      hostRemoteConnected.value = Boolean(data.remoteConnected);
      hostRemoteLabel.value = data.controllerLabel || '';
    }
  } catch {
    // offline safe
  }
}

function notifyHostClose() {
  if (isRemoteMode || !roomId) return;
  try {
    const payload = JSON.stringify({ room: roomId, hostId });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(API_PREFIX + '/remote/host/close', new Blob([payload], { type: 'application/json' }));
    }
  } catch {
    // ignore
  }
}

async function connectRemote() {
  if (!isRemoteMode) return;
  if (!roomId) {
    remoteStatus.value = 'missing';
    remoteNoticeTitle.value = '请扫描预览页专属二维码';
    remoteNoticeDetail.value = '未检测到目标预览页通道标识，请直接在被控 PPT 预览页打开「手机遥控」重新扫码。';
    return;
  }
  remoteStatus.value = 'connecting';
  try {
    const res = await fetch(API_PREFIX + '/remote/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: roomId, controllerId, label: deviceLabel }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      applyRemoteError(res.status, data);
      return;
    }
    remoteStatus.value = 'connected';
    if (typeof data.seq === 'number') lastRemoteSeq = data.seq;
    if (typeof data.index === 'number') {
      currentIndex.value = Math.max(0, Math.min(slides.value.length - 1, data.index));
    }
  } catch {
    remoteStatus.value = 'offline';
    remoteNoticeTitle.value = '无法连接到演示服务';
    remoteNoticeDetail.value = '网络异常或演示服务未就绪，请检查网络后重试。';
  }
}

async function disconnectFromHost() {
  if (isRemoteMode || hostDisconnecting.value) return;
  hostDisconnecting.value = true;
  try {
    const res = await fetch(API_PREFIX + '/remote/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: roomId, role: 'host', hostId }),
    });
    if (res.ok) {
      hostRemoteConnected.value = false;
      hostRemoteLabel.value = '';
    }
  } finally {
    hostDisconnecting.value = false;
  }
}

async function disconnectFromRemote() {
  if (!isRemoteMode || !roomId) return;
  try {
    await fetch(API_PREFIX + '/remote/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: roomId, role: 'remote', controllerId }),
    });
  } catch {
    // ignore
  }
  remoteStatus.value = 'disconnected';
  remoteNoticeTitle.value = '已主动断开遥控连接';
  remoteNoticeDetail.value = '当前被控预览页已释放，其他设备现在可以扫码接管，你也可以点击下方按钮重新连接。';
}

function goTo(idx) {
  if (!slides.value.length) return;
  if (isRemoteMode && remoteStatus.value !== 'connected') return;
  const clamped = Math.max(0, Math.min(slides.value.length - 1, idx));
  currentIndex.value = clamped;
  showGrid.value = false;
  void syncRemote('goto', clamped);
}
function nextSlide() { goTo(currentIndex.value + 1); }
function prevSlide() { goTo(currentIndex.value - 1); }

async function syncRemote(action, index) {
  if (!roomId) return;
  if (isRemoteMode && remoteStatus.value !== 'connected') return;
  try {
    const res = await fetch(API_PREFIX + '/remote/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        room: roomId,
        role: isRemoteMode ? 'remote' : 'host',
        hostId: isRemoteMode ? undefined : hostId,
        controllerId: isRemoteMode ? controllerId : undefined,
        action,
        index,
        total: slides.value.length,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      if (isRemoteMode) applyRemoteError(res.status, data);
      return;
    }
    if (typeof data.seq === 'number') lastRemoteSeq = data.seq;
    if (!isRemoteMode) {
      hostRemoteConnected.value = Boolean(data.remoteConnected);
      hostRemoteLabel.value = data.controllerLabel || '';
    }
  } catch {
    // offline safe
  }
}

async function pollRemoteState() {
  if (!roomId) return;
  if (isRemoteMode && remoteStatus.value !== 'connected') return;
  try {
    const qs = isRemoteMode
      ? 'room=' + encodeURIComponent(roomId) + '&role=remote&controllerId=' + encodeURIComponent(controllerId)
      : 'room=' + encodeURIComponent(roomId) + '&role=host&hostId=' + encodeURIComponent(hostId) + '&index=' + currentIndex.value + '&total=' + slides.value.length;
    const res = await fetch(API_PREFIX + '/remote/state?' + qs);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      if (isRemoteMode) applyRemoteError(res.status, data);
      return;
    }
    if (!isRemoteMode) {
      hostRemoteConnected.value = Boolean(data.remoteConnected);
      hostRemoteLabel.value = data.controllerLabel || '';
    }
    if (typeof data.seq === 'number' && data.seq > lastRemoteSeq) {
      lastRemoteSeq = data.seq;
      if (typeof data.index === 'number' && data.index !== currentIndex.value) {
        currentIndex.value = Math.max(0, Math.min(slides.value.length - 1, data.index));
      }
    }
  } catch {
    // ignore
  }
}

function openRemoteModal() {
  showRemoteModal.value = true;
  void initHostRoom();
}

async function handleExportPptx() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    await exportDeckToPptx({ ...deck.value, theme: theme.value });
  } finally {
    exporting.value = false;
  }
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function copyRemoteLink() {
  navigator.clipboard?.writeText(remoteUrl.value).then(() => {
    copiedRemote.value = true;
    window.setTimeout(() => { copiedRemote.value = false; }, 1800);
  }).catch(() => {});
}

function renderActiveChart() {
  if (chartInst) {
    chartInst.dispose();
    chartInst = null;
  }
  const s = activeSlide.value;
  if (!chartRef.value || !s?.chart) return;
  chartInst = echarts.init(chartRef.value, null, {
    devicePixelRatio: Math.max(window.devicePixelRatio || 1, 2),
  });
  const c = s.chart;
  const textColor = theme.value === 'light' ? '#334155' : '#cbd5e1';
  const gridColor = theme.value === 'light' ? 'rgba(15,23,42,0.08)' : 'rgba(148,163,184,0.14)';

  if (c.option) {
    chartInst.setOption(c.option);
    return;
  }

  chartInst.setOption({
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: { top: 4, textStyle: { color: textColor } },
    grid: { left: 42, right: 42, top: 44, bottom: 32 },
    xAxis: { type: 'category', data: c.categories || [], axisLabel: { color: textColor } },
    yAxis: [
      { type: 'value', axisLabel: { color: textColor }, splitLine: { lineStyle: { color: gridColor } } },
      { type: 'value', axisLabel: { color: textColor }, splitLine: { show: false } },
    ],
    series: [
      {
        name: c.barName || '产出',
        type: 'bar',
        barWidth: 34,
        data: c.barData || [],
        itemStyle: {
          borderRadius: [8, 8, 0, 0],
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: '#38bdf8' },
            { offset: 1, color: '#6366f1' },
          ]),
        },
      },
      ...(Array.isArray(c.lineData)
        ? [{
            name: c.lineName || '趋势',
            type: 'line',
            yAxisIndex: 1,
            smooth: true,
            data: c.lineData,
            lineStyle: { width: 3, color: '#34d399' },
            itemStyle: { color: '#34d399' },
          }]
        : []),
    ],
  });
}

function onKeyDown(e) {
  if (isRemoteMode) return;
  if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') {
    e.preventDefault();
    nextSlide();
  } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
    e.preventDefault();
    prevSlide();
  } else if (e.key === 'g' || e.key === 'G') {
    showGrid.value = !showGrid.value;
  } else if (e.key === 'n' || e.key === 'N') {
    showNotes.value = !showNotes.value;
  } else if (e.key === 'f' || e.key === 'F') {
    toggleFullscreen();
  }
}

function onResize() {
  updateStageScale();
  chartInst?.resize();
}

watch([currentIndex, theme, showGrid, showNotes], () => {
  nextTick(() => {
    updateStageScale();
    renderActiveChart();
  });
});

onMounted(() => {
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onResize);
  window.addEventListener('pagehide', notifyHostClose);
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    stageObserver = new ResizeObserver(() => updateStageScale());
    stageObserver.observe(stageRef.value);
  }
  nextTick(() => {
    updateStageScale();
    renderActiveChart();
  });
  if (isRemoteMode) {
    void connectRemote();
  } else {
    void initHostRoom();
  }
  pollTimer = window.setInterval(pollRemoteState, 800);
});

onUnmounted(() => {
  notifyHostClose();
  window.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('resize', onResize);
  window.removeEventListener('pagehide', notifyHostClose);
  document.removeEventListener('fullscreenchange', handleFullscreenChange);
  stageObserver?.disconnect();
  if (topHudTimer) clearTimeout(topHudTimer);
  if (bottomHudTimer) clearTimeout(bottomHudTimer);
  if (pollTimer) clearInterval(pollTimer);
  chartInst?.dispose();
});
</script>

<template>
  <!-- Phone Wireless Remote Controller Mode (?remote=1&room=...) -->
  <div v-if="isRemoteMode" class="remote-app">
    <div class="remote-head">
      <span class="remote-badge" :class="{ ok: remoteStatus === 'connected', warn: remoteStatus === 'occupied' || remoteStatus === 'disconnected' || remoteStatus === 'offline' || remoteStatus === 'missing' }">
        {{ remoteStatus === 'connected' ? '● 已连接专属预览页' : remoteStatus === 'connecting' ? '正在连接预览页...' : 'LoomSlides 无线遥控器' }}
      </span>
      <div class="remote-head-right">
        <span v-if="remoteStatus === 'connected'" class="remote-count">{{ currentIndex + 1 }} / {{ slides.length }}</span>
        <button v-if="remoteStatus === 'connected'" class="remote-mini-btn" @click="disconnectFromRemote">断开</button>
      </div>
    </div>

    <div v-if="remoteStatus === 'connecting'" class="remote-status-card">
      <div class="remote-status-icon">◌</div>
      <h2>正在连接被控预览页...</h2>
      <p>正在校验专属遥控通道（{{ shortRoomCode }}），请稍候。</p>
    </div>

    <div v-else-if="remoteStatus !== 'connected'" class="remote-status-card" :class="remoteStatus">
      <div class="remote-status-icon">{{ remoteStatus === 'occupied' ? '🔒' : '⚠' }}</div>
      <h2>{{ remoteNoticeTitle || '无法建立遥控连接' }}</h2>
      <p>{{ remoteNoticeDetail }}</p>
      <div v-if="remoteStatus === 'occupied' && remoteOccupiedBy" class="remote-status-meta">
        当前已连接设备：{{ remoteOccupiedBy }}
      </div>
      <div class="remote-status-actions">
        <button v-if="remoteStatus !== 'missing'" class="remote-btn primary" @click="connectRemote">
          {{ remoteStatus === 'occupied' ? '重新检测连接' : '重新连接' }}
        </button>
      </div>
    </div>

    <template v-else>
      <div class="remote-card">
        <div class="remote-kicker">{{ activeSlide.kicker || '当前页' }}</div>
        <h2 class="remote-title">{{ activeSlide.title }}</h2>
        <div class="remote-notes-label">演讲者备注</div>
        <p class="remote-notes">{{ activeSlide.notes || '当前页暂无备注' }}</p>
      </div>
      <div class="remote-controls">
        <button class="remote-btn" :disabled="currentIndex <= 0" @click="prevSlide">上一页</button>
        <button class="remote-btn primary" :disabled="currentIndex >= slides.length - 1" @click="nextSlide">下一页</button>
      </div>
      <div class="remote-jumper">
        <button
          v-for="(s, idx) in slides"
          :key="s.id || idx"
          class="remote-jump-btn"
          :class="{ active: idx === currentIndex }"
          @click="goTo(idx)"
        >
          <span class="jump-num">{{ String(idx + 1).padStart(2, '0') }}</span>
          <span class="jump-title">{{ s.title }}</span>
        </button>
      </div>
    </template>
  </div>

  <!-- Main Interactive Presentation Stage -->
  <div
    v-else
    class="deck-root"
    :class="[
      theme,
      {
        'is-fullscreen': isFullscreen,
        'top-hud-hidden': isFullscreen && !topHudVisible && !showGrid && !showRemoteModal,
        'bottom-hud-hidden': isFullscreen && !bottomHudVisible && !showGrid && !showRemoteModal,
      },
    ]"
    @mousemove="onStageMouseMove"
  >
    <header class="deck-bar" @mouseenter="topHudPinned = true" @mouseleave="topHudPinned = false; scheduleHideTopHud(500)">
      <div class="deck-brand">
        <span class="brand-dot"></span>
        <strong>{{ deck.title }}</strong>
        <span class="page-pill">{{ currentIndex + 1 }} / {{ slides.length }}</span>
      </div>
      <div class="deck-tools">
        <button class="tool-btn" @click="showGrid = !showGrid" title="总览 (G)">总览</button>
        <button class="tool-btn" @click="showNotes = !showNotes" title="备注 (N)">备注</button>
        <button class="tool-btn" :class="{ 'remote-live': hostRemoteConnected }" @click="openRemoteModal">
          <span v-if="hostRemoteConnected" class="live-dot"></span>
          {{ hostRemoteConnected ? '遥控已连接' : '手机遥控' }}
        </button>
        <button v-if="hostRemoteConnected" class="tool-btn danger" :disabled="hostDisconnecting" @click="disconnectFromHost">
          {{ hostDisconnecting ? '断开中...' : '断开遥控' }}
        </button>
        <button class="tool-btn" @click="theme = theme === 'dark' ? 'light' : 'dark'">{{ theme === 'dark' ? '浅色' : '深色' }}</button>
        <button class="tool-btn primary" :disabled="exporting" @click="handleExportPptx">{{ exporting ? '导出中...' : '导出 PPTX' }}</button>
        <button class="tool-btn" @click="toggleFullscreen" title="全屏 (F)">{{ isFullscreen ? '退出全屏' : '全屏' }}</button>
      </div>
    </header>

    <main ref="stageRef" class="stage-wrap">
      <!-- Thumbnail Overview Grid -->
      <div v-if="showGrid" class="grid-overview">
        <button
          v-for="(s, idx) in slides"
          :key="s.id || idx"
          class="thumb-card"
          :class="{ active: idx === currentIndex }"
          @click="goTo(idx)"
        >
          <span class="thumb-num">{{ String(idx + 1).padStart(2, '0') }}</span>
          <div class="thumb-kicker">{{ s.kicker || s.layout }}</div>
          <div class="thumb-title">{{ s.title }}</div>
        </button>
      </div>

      <!-- Active Auto-Scaled 16:9 (1280×720) Cinema Slide Canvas -->
      <div v-else class="slide-scaler" :style="{ transform: 'scale(' + slideScale + ')' }">
        <section class="slide-canvas" :class="'layout-' + (activeSlide.layout || 'bullets')">
        <div class="slide-glow"></div>
        <div v-if="activeSlide.kicker" class="slide-kicker">{{ activeSlide.kicker }}</div>

        <!-- Cover / Closing -->
        <div v-if="activeSlide.layout === 'cover' || activeSlide.layout === 'closing'" class="center-hero">
          <h1 class="hero-title">{{ activeSlide.title }}</h1>
          <p v-if="activeSlide.subtitle" class="hero-sub">{{ activeSlide.subtitle }}</p>
          <div v-if="activeSlide.tags?.length" class="tag-row">
            <span v-for="t in activeSlide.tags" :key="t" class="hero-tag">{{ t }}</span>
          </div>
        </div>

        <!-- Agenda -->
        <template v-else-if="activeSlide.layout === 'agenda'">
          <h2 class="slide-title">{{ activeSlide.title }}</h2>
          <div class="agenda-grid">
            <div v-for="(item, i) in activeSlide.items || []" :key="i" class="glass-card">
              <div class="agenda-num">{{ item.num || '0' + (i + 1) }}</div>
              <div class="card-h">{{ item.title }}</div>
              <div class="card-p">{{ item.desc }}</div>
            </div>
          </div>
        </template>

        <!-- KPI Grid -->
        <template v-else-if="activeSlide.layout === 'kpi-grid'">
          <h2 class="slide-title">{{ activeSlide.title }}</h2>
          <div class="kpi-row">
            <div v-for="(k, i) in activeSlide.kpis || []" :key="i" class="kpi-card">
              <div class="kpi-label">{{ k.label }}</div>
              <div class="kpi-val">{{ k.value }}</div>
              <div class="kpi-delta">{{ k.delta }}</div>
            </div>
          </div>
          <ul v-if="activeSlide.bullets?.length" class="bullet-list">
            <li v-for="(b, i) in activeSlide.bullets" :key="i">{{ b }}</li>
          </ul>
        </template>

        <!-- Chart Split -->
        <template v-else-if="activeSlide.layout === 'chart-split'">
          <h2 class="slide-title">{{ activeSlide.title }}</h2>
          <div class="split-body">
            <ul class="bullet-list">
              <li v-for="(b, i) in activeSlide.bullets || []" :key="i">{{ b }}</li>
            </ul>
            <div class="chart-panel">
              <div ref="chartRef" class="chart-box"></div>
            </div>
          </div>
        </template>

        <!-- Two Column Comparison -->
        <template v-else-if="activeSlide.layout === 'two-column'">
          <h2 class="slide-title">{{ activeSlide.title }}</h2>
          <div class="compare-grid">
            <div class="glass-card">
              <div class="col-head">
                <strong>{{ activeSlide.leftTitle }}</strong>
                <span v-if="activeSlide.leftBadge" class="col-badge">{{ activeSlide.leftBadge }}</span>
              </div>
              <ul class="bullet-list">
                <li v-for="(b, i) in activeSlide.leftItems || []" :key="i">{{ b }}</li>
              </ul>
            </div>
            <div class="glass-card highlight">
              <div class="col-head">
                <strong>{{ activeSlide.rightTitle }}</strong>
                <span v-if="activeSlide.rightBadge" class="col-badge accent">{{ activeSlide.rightBadge }}</span>
              </div>
              <ul class="bullet-list">
                <li v-for="(b, i) in activeSlide.rightItems || []" :key="i">{{ b }}</li>
              </ul>
            </div>
          </div>
        </template>

        <!-- Timeline -->
        <template v-else-if="activeSlide.layout === 'timeline'">
          <h2 class="slide-title">{{ activeSlide.title }}</h2>
          <div class="timeline-row">
            <div v-for="(st, i) in activeSlide.steps || []" :key="i" class="glass-card step-card">
              <div class="step-phase">{{ st.phase }}</div>
              <div class="card-h">{{ st.title }}</div>
              <div class="card-p">{{ st.desc }}</div>
            </div>
          </div>
        </template>

        <!-- Default Bullets -->
        <template v-else>
          <h2 class="slide-title">{{ activeSlide.title }}</h2>
          <ul class="bullet-list">
            <li v-for="(b, i) in activeSlide.bullets || []" :key="i">{{ b }}</li>
          </ul>
        </template>

        <div class="slide-progress" :style="{ width: (((currentIndex + 1) / Math.max(1, slides.length)) * 100) + '%' }"></div>
        </section>
      </div>
    </main>

    <!-- Speaker Notes Strip -->
    <div v-if="showNotes" class="notes-strip">
      <strong>演讲备注：</strong>
      <span>{{ activeSlide.notes || '当前页暂无备注' }}</span>
    </div>

    <!-- Bottom Nav Bar -->
    <footer class="deck-footer" @mouseenter="bottomHudPinned = true" @mouseleave="bottomHudPinned = false; scheduleHideBottomHud(500)">
      <button class="nav-btn" :disabled="currentIndex <= 0" @click="prevSlide">← 上一页</button>
      <div class="dot-strip">
        <button
          v-for="(s, idx) in slides"
          :key="s.id || idx"
          class="slide-dot"
          :class="{ active: idx === currentIndex }"
          :title="s.title"
          @click="goTo(idx)"
        ></button>
      </div>
      <button class="nav-btn primary" :disabled="currentIndex >= slides.length - 1" @click="nextSlide">下一页 →</button>
    </footer>

    <!-- Phone Remote Modal -->
    <div v-if="showRemoteModal" class="modal-mask" @click.self="showRemoteModal = false">
      <div class="modal-box">
        <div class="modal-head">
          <h3>手机扫码无线遥控演讲</h3>
          <span class="room-pill">本页专属通道 {{ shortRoomCode }}</span>
        </div>
        <p>每个打开的预览页均拥有独立遥控通道，仅允许单台设备同时连接，避免多人扫码互相干扰。</p>
        <div class="remote-conn-banner" :class="{ connected: hostRemoteConnected }">
          <div class="remote-conn-text">
            <span class="conn-dot"></span>
            <span v-if="hostRemoteConnected">已连接遥控设备（{{ hostRemoteLabel || '移动设备' }}），其他设备扫码将被拦截</span>
            <span v-else>等待扫码连接 · 扫码后仅控制当前这个预览页</span>
          </div>
          <button v-if="hostRemoteConnected" class="tool-btn danger" :disabled="hostDisconnecting" @click="disconnectFromHost">
            {{ hostDisconnecting ? '断开中...' : '断开遥控' }}
          </button>
        </div>
        <div v-if="remoteQrSvg" class="remote-qr" v-html="remoteQrSvg"></div>
        <div class="remote-link-box">{{ remoteUrl }}</div>
        <div class="modal-actions">
          <button class="tool-btn primary" @click="copyRemoteLink">{{ copiedRemote ? '已复制链接' : '复制遥控链接' }}</button>
          <a class="tool-btn" :href="remoteUrl" target="_blank" rel="noopener">新窗口试玩遥控器</a>
          <button class="tool-btn" @click="showRemoteModal = false">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
* { box-sizing: border-box; }
html, body, #app { margin: 0; padding: 0; width: 100%; height: 100%; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
.deck-root { position: relative; display: flex; flex-direction: column; width: 100%; height: 100%; background: radial-gradient(circle at 18% 12%, #132145 0%, #060b18 65%); color: #f8fafc; overflow: hidden; }
.deck-root.light { background: radial-gradient(circle at 18% 12%, #e0f2fe 0%, #f8fafc 65%); color: #0f172a; }
.deck-bar { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 18px; border-bottom: 1px solid rgba(148,163,184,0.18); background: rgba(7,14,32,0.78); backdrop-filter: blur(12px); flex-wrap: wrap; z-index: 30; transition: opacity 0.25s ease, transform 0.25s ease; }
.deck-root.light .deck-bar { background: rgba(255,255,255,0.88); }
.deck-brand { display: flex; align-items: center; gap: 10px; font-size: 14px; }
.brand-dot { width: 10px; height: 10px; border-radius: 50%; background: linear-gradient(135deg, #38bdf8, #6366f1); box-shadow: 0 0 12px #38bdf8; }
.page-pill { padding: 2px 9px; border-radius: 999px; font-size: 12px; background: rgba(56,189,248,0.16); color: #38bdf8; font-weight: 700; }
.deck-tools { display: flex; gap: 6px; flex-wrap: wrap; }
.tool-btn { padding: 6px 12px; border-radius: 8px; border: 1px solid rgba(148,163,184,0.28); background: rgba(30,41,59,0.55); color: inherit; font-size: 12px; font-weight: 600; cursor: pointer; text-decoration: none; }
.deck-root.light .tool-btn { background: #fff; }
.tool-btn.primary { border-color: transparent; background: linear-gradient(135deg, #4f46e5, #0284c7); color: #fff; }
.tool-btn.remote-live { border-color: rgba(52,211,153,0.55); background: rgba(16,185,129,0.16); color: #6ee7b7; display: inline-flex; align-items: center; gap: 6px; }
.deck-root.light .tool-btn.remote-live { color: #047857; background: rgba(16,185,129,0.14); }
.tool-btn.danger { border-color: rgba(248,113,113,0.5); background: rgba(239,68,68,0.16); color: #fca5a5; }
.deck-root.light .tool-btn.danger { color: #dc2626; background: rgba(239,68,68,0.1); }
.live-dot { width: 7px; height: 7px; border-radius: 50%; background: #34d399; box-shadow: 0 0 8px #34d399; }
.stage-wrap { flex: 1; position: relative; display: flex; align-items: center; justify-content: center; padding: 10px 14px; min-height: 0; overflow: hidden; }
.slide-scaler { width: 1280px; height: 720px; flex-shrink: 0; transform-origin: center center; will-change: transform; }
.slide-canvas { position: relative; width: 1280px; height: 720px; padding: 48px 60px 54px; border-radius: 20px; background: linear-gradient(145deg, rgba(13,24,52,0.95) 0%, rgba(7,13,30,0.98) 100%); border: 1px solid rgba(56,189,248,0.28); box-shadow: 0 28px 72px rgba(0,0,0,0.55); display: flex; flex-direction: column; overflow: hidden; }
.deck-root.light .slide-canvas { background: linear-gradient(145deg, #ffffff 0%, #f8fafc 100%); box-shadow: 0 20px 50px rgba(15,23,42,0.12); }
.deck-root.is-fullscreen { background: #040814; }
.deck-root.light.is-fullscreen { background: #f8fafc; }
.deck-root.is-fullscreen .stage-wrap { position: fixed; inset: 0; padding: 0; }
.deck-root.is-fullscreen .slide-canvas { border-radius: 0; border: none; box-shadow: none; }
.deck-root.is-fullscreen .deck-bar { position: fixed; top: 0; left: 0; right: 0; border-bottom-color: rgba(148,163,184,0.14); }
.deck-root.is-fullscreen .deck-footer { position: fixed; left: 50%; right: auto; bottom: 14px; transform: translateX(-50%); gap: 14px; padding: 7px 14px; border-radius: 999px; border: 1px solid rgba(56,189,248,0.28); background: rgba(7,14,32,0.84); box-shadow: 0 12px 32px rgba(0,0,0,0.45); z-index: 30; }
.deck-root.light.is-fullscreen .deck-footer { background: rgba(255,255,255,0.92); border-color: rgba(15,23,42,0.14); box-shadow: 0 10px 28px rgba(15,23,42,0.14); }
.deck-root.is-fullscreen .notes-strip { position: fixed; bottom: 0; left: 0; right: 0; z-index: 29; }
.deck-root.is-fullscreen.top-hud-hidden .deck-bar { opacity: 0; transform: translateY(-100%); pointer-events: none; }
.deck-root.is-fullscreen.bottom-hud-hidden .deck-footer { opacity: 0; transform: translate(-50%, 150%); pointer-events: none; }
.slide-glow { position: absolute; width: 560px; height: 560px; right: -140px; top: -180px; border-radius: 50%; background: radial-gradient(circle, rgba(56,189,248,0.24), transparent 70%); pointer-events: none; }
.slide-kicker { font-size: 15px; font-weight: 800; letter-spacing: 2.5px; color: #38bdf8; margin-bottom: 10px; text-transform: uppercase; }
.slide-title { margin: 0 0 26px; font-size: 40px; font-weight: 800; line-height: 1.2; letter-spacing: -0.02em; }
.center-hero { margin: auto; text-align: center; width: 100%; max-width: 1080px; }
.hero-title { margin: 0 0 22px; font-size: 72px; font-weight: 900; line-height: 1.12; letter-spacing: -0.02em; background: linear-gradient(135deg, #fff 15%, #7dd3fc 60%, #c4b5fd 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
.deck-root.light .hero-title { background: linear-gradient(135deg, #0f172a, #2563eb); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
.hero-sub { margin: 0 0 34px; font-size: 26px; color: #94a3b8; line-height: 1.55; }
.tag-row { display: flex; gap: 14px; justify-content: center; flex-wrap: wrap; }
.hero-tag { padding: 10px 22px; border-radius: 999px; background: rgba(56,189,248,0.15); border: 1px solid rgba(56,189,248,0.42); font-size: 16px; font-weight: 700; color: #7dd3fc; }
.deck-root.light .hero-tag { color: #0284c7; }
.agenda-grid, .compare-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px; flex: 1; }
.glass-card { padding: 26px 28px; border-radius: 18px; background: rgba(15,23,42,0.7); border: 1px solid rgba(148,163,184,0.22); display: flex; flex-direction: column; gap: 12px; }
.deck-root.light .glass-card { background: #f8fafc; }
.glass-card.highlight { border-color: rgba(56,189,248,0.58); box-shadow: 0 0 32px rgba(56,189,248,0.14); }
.agenda-num, .step-phase { font-size: 16px; font-weight: 800; color: #38bdf8; }
.card-h { font-size: 24px; font-weight: 700; line-height: 1.3; }
.card-p { font-size: 18px; color: #94a3b8; line-height: 1.6; }
.kpi-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 18px; margin-bottom: 24px; }
.kpi-card { padding: 24px 22px; border-radius: 18px; background: rgba(15,23,42,0.74); border: 1px solid rgba(56,189,248,0.3); }
.deck-root.light .kpi-card { background: #f1f5f9; }
.kpi-label { font-size: 15px; color: #94a3b8; }
.kpi-val { font-size: 46px; font-weight: 900; color: #38bdf8; margin: 10px 0 8px; line-height: 1.1; }
.kpi-delta { font-size: 15px; font-weight: 700; color: #34d399; }
.bullet-list { margin: 0; padding-left: 24px; display: flex; flex-direction: column; gap: 14px; font-size: 20px; line-height: 1.65; }
.split-body { display: grid; grid-template-columns: 0.88fr 1.32fr; gap: 28px; flex: 1; min-height: 0; align-items: stretch; }
.split-body .bullet-list { justify-content: center; }
.chart-panel { height: 100%; min-height: 360px; border-radius: 18px; background: rgba(15,23,42,0.58); border: 1px solid rgba(148,163,184,0.2); padding: 14px; display: flex; flex-direction: column; }
.deck-root.light .chart-panel { background: #f8fafc; }
.chart-box { width: 100%; flex: 1; min-height: 320px; }
.col-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; font-size: 24px; }
.col-badge { padding: 4px 12px; border-radius: 999px; font-size: 13px; background: rgba(148,163,184,0.2); color: #94a3b8; }
.col-badge.accent { background: rgba(56,189,248,0.2); color: #38bdf8; }
.timeline-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 20px; flex: 1; align-items: stretch; }
.slide-progress { position: absolute; left: 0; bottom: 0; height: 5px; background: linear-gradient(90deg, #38bdf8, #6366f1); transition: width 0.25s ease; }
.grid-overview { width: 100%; max-width: 1280px; max-height: 100%; overflow: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; padding: 12px; }
.thumb-card { text-align: left; padding: 18px; border-radius: 14px; border: 1px solid rgba(148,163,184,0.25); background: rgba(15,23,42,0.78); color: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 6px; }
.deck-root.light .thumb-card { background: #fff; }
.thumb-card.active { border-color: #38bdf8; box-shadow: 0 0 0 2px rgba(56,189,248,0.3); }
.thumb-num { font-size: 12px; font-weight: 800; color: #38bdf8; }
.thumb-kicker { font-size: 12px; color: #94a3b8; }
.thumb-title { font-size: 16px; font-weight: 700; }
.notes-strip { padding: 10px 22px; background: rgba(15,23,42,0.92); border-top: 1px solid rgba(56,189,248,0.28); font-size: 14px; color: #cbd5e1; }
.deck-footer { display: flex; justify-content: space-between; align-items: center; padding: 10px 22px; border-top: 1px solid rgba(148,163,184,0.18); background: rgba(7,14,32,0.78); backdrop-filter: blur(12px); transition: opacity 0.25s ease, transform 0.25s ease; }
.deck-root.light .deck-footer { background: rgba(255,255,255,0.88); }
.nav-btn { padding: 7px 16px; border-radius: 9px; border: 1px solid rgba(148,163,184,0.3); background: transparent; color: inherit; font-weight: 600; cursor: pointer; }
.nav-btn.primary { border-color: transparent; background: linear-gradient(135deg, #4f46e5, #0284c7); color: #fff; }
.nav-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.dot-strip { display: flex; gap: 7px; }
.slide-dot { width: 10px; height: 10px; border-radius: 50%; border: none; background: rgba(148,163,184,0.35); cursor: pointer; padding: 0; }
.slide-dot.active { width: 26px; border-radius: 999px; background: #38bdf8; }
.modal-mask { position: fixed; inset: 0; background: rgba(2,6,23,0.72); display: flex; align-items: center; justify-content: center; z-index: 99; padding: 20px; }
.modal-box { width: 100%; max-width: 520px; padding: 24px; border-radius: 18px; background: #0f172a; border: 1px solid rgba(56,189,248,0.45); color: #f8fafc; }
.modal-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; flex-wrap: wrap; }
.modal-box h3 { margin: 0; }
.room-pill { padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: 0.5px; background: rgba(56,189,248,0.16); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.35); }
.modal-box p { margin: 0 0 12px; font-size: 13px; color: #94a3b8; line-height: 1.6; }
.remote-conn-banner { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; border-radius: 12px; background: rgba(30,41,59,0.65); border: 1px solid rgba(148,163,184,0.25); margin-bottom: 14px; font-size: 12px; color: #cbd5e1; }
.remote-conn-banner.connected { background: rgba(16,185,129,0.14); border-color: rgba(52,211,153,0.45); color: #a7f3d0; }
.remote-conn-text { display: flex; align-items: center; gap: 8px; line-height: 1.45; }
.conn-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: #94a3b8; }
.remote-conn-banner.connected .conn-dot { background: #34d399; box-shadow: 0 0 10px #34d399; }
.remote-qr { width: 184px; height: 184px; margin: 0 auto 14px; padding: 8px; border-radius: 12px; background: #fff; }
.remote-qr svg { display: block; width: 100%; height: 100%; }
.remote-link-box { padding: 10px 12px; border-radius: 10px; background: #020617; border: 1px solid rgba(148,163,184,0.25); font-family: monospace; font-size: 12px; color: #7dd3fc; word-break: break-all; margin-bottom: 14px; }
.modal-actions { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
.remote-app { min-height: 100%; background: #070e20; color: #f8fafc; padding: 20px; display: flex; flex-direction: column; gap: 18px; }
.remote-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.remote-head-right { display: flex; align-items: center; gap: 10px; }
.remote-badge { padding: 4px 12px; border-radius: 999px; background: rgba(56,189,248,0.18); color: #38bdf8; font-size: 12px; font-weight: 700; }
.remote-badge.ok { background: rgba(16,185,129,0.18); color: #34d399; }
.remote-badge.warn { background: rgba(245,158,11,0.18); color: #fbbf24; }
.remote-mini-btn { padding: 4px 10px; border-radius: 8px; border: 1px solid rgba(248,113,113,0.45); background: rgba(239,68,68,0.15); color: #fca5a5; font-size: 12px; font-weight: 600; cursor: pointer; }
.remote-count { font-size: 18px; font-weight: 800; color: #38bdf8; }
.remote-status-card { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 28px 22px; border-radius: 18px; background: rgba(15,23,42,0.88); border: 1px solid rgba(148,163,184,0.3); gap: 12px; }
.remote-status-card.occupied { border-color: rgba(245,158,11,0.55); background: linear-gradient(160deg, rgba(120,53,15,0.22), rgba(15,23,42,0.92)); }
.remote-status-card.disconnected, .remote-status-card.offline { border-color: rgba(248,113,113,0.45); }
.remote-status-icon { font-size: 40px; line-height: 1; }
.remote-status-card h2 { margin: 0; font-size: 21px; font-weight: 800; color: #f8fafc; }
.remote-status-card p { margin: 0; max-width: 360px; font-size: 14px; line-height: 1.7; color: #cbd5e1; }
.remote-status-meta { padding: 6px 14px; border-radius: 999px; font-size: 12px; font-weight: 700; color: #fcd34d; background: rgba(245,158,11,0.14); border: 1px solid rgba(245,158,11,0.35); }
.remote-status-actions { margin-top: 8px; width: 100%; max-width: 280px; display: flex; flex-direction: column; gap: 10px; }
.remote-card { flex: 1; padding: 20px; border-radius: 18px; background: rgba(15,23,42,0.85); border: 1px solid rgba(56,189,248,0.3); }
.remote-kicker { font-size: 12px; color: #38bdf8; font-weight: 700; margin-bottom: 6px; }
.remote-title { margin: 0 0 16px; font-size: 22px; }
.remote-notes-label { font-size: 12px; color: #94a3b8; margin-bottom: 6px; }
.remote-notes { margin: 0; font-size: 15px; line-height: 1.7; color: #e2e8f0; }
.remote-controls { display: grid; grid-template-columns: 1fr 1.4fr; gap: 12px; }
.remote-btn { padding: 18px; border-radius: 14px; border: 1px solid rgba(148,163,184,0.3); background: #1e293b; color: #fff; font-size: 17px; font-weight: 800; cursor: pointer; }
.remote-btn.primary { border-color: transparent; background: linear-gradient(135deg, #4f46e5, #0284c7); }
.remote-btn:disabled { opacity: 0.4; }
.remote-jumper { display: flex; gap: 8px; overflow-x: auto; padding-bottom: 2px; }
.remote-jump-btn { flex: 0 0 auto; max-width: 180px; display: flex; align-items: center; gap: 6px; padding: 9px 12px; border-radius: 10px; border: 1px solid rgba(148,163,184,0.24); background: rgba(15,23,42,0.75); color: #cbd5e1; font-size: 12px; cursor: pointer; }
.remote-jump-btn.active { border-color: #38bdf8; background: rgba(56,189,248,0.18); color: #f8fafc; }
.jump-num { font-weight: 800; color: #38bdf8; flex-shrink: 0; }
.jump-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
`,
  );

  // Instant zero-wait starter HTML in dist/index.html before first Vite build
  writeFile(
    path.join(paths.distDir, 'index.html'),
    `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${escapeHtml(displayName)}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#070e20;color:#f8fafc;font-family:-apple-system,sans-serif}.box{max-width:520px;padding:32px;border-radius:20px;background:rgba(15,23,42,.88);border:1px solid rgba(56,189,248,.35);text-align:center}h1{margin:0 0 10px;font-size:26px}p{color:#94a3b8;line-height:1.6}</style></head><body><div class="box"><div style="color:#38bdf8;font-weight:800;font-size:12px;margin-bottom:8px">LOOMSLIDES · 交互式演讲 PPT 基座已就绪</div><h1>${escapeHtml(displayName)}</h1><p>智能体正在为您编排交互式幻灯片、活图表与演讲备注，构建完成后将自动刷新呈现。</p></div></body></html>`,
  );

  return paths;
}
