import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveLoomCraftDataDir } from '../config/env.js';
import { projectDenyReason, ProjectPathDeniedError } from './project-path-policy.js';

const ROOT_DIR = path.join(resolveLoomCraftDataDir(), 'miniprogram');

export interface MiniprogramProjectPaths {
  rootDir: string;
  appDir: string;
  docsDir: string;
  dataDir: string;
  distDir: string;
  serverDir: string;
  readmePath: string;
}

interface MiniprogramServerConfig {
  enabled?: boolean;
}

export interface MiniprogramTemplateInput {
  appId: string;
  name?: string;
  prompt?: string;
  notes?: string;
}

export interface ProjectFileTreeNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children?: ProjectFileTreeNode[];
}

export interface ProjectTextFile {
  path: string;
  content: string;
  size: number;
  updatedAt: number;
}

export function getMiniprogramRootDir(): string {
  return ROOT_DIR;
}

export function getMiniprogramProjectDir(appId: string): string {
  return path.join(ROOT_DIR, appId);
}

export function getMiniprogramProjectPaths(appId: string): MiniprogramProjectPaths {
  const rootDir = getMiniprogramProjectDir(appId);
  return {
    rootDir,
    appDir: path.join(rootDir, 'app'),
    docsDir: path.join(rootDir, 'docs'),
    dataDir: path.join(rootDir, 'data'),
    distDir: path.join(rootDir, 'dist'),
    serverDir: path.join(rootDir, 'server'),
    readmePath: path.join(rootDir, 'README.md'),
  };
}

/**
 * Canonical safe Vite config. Non-super-admin projects are pinned to this exact
 * template so AI-generated configs cannot smuggle in custom Node plugins/scripts.
 */
export const DEFAULT_VITE_CONFIG_TEMPLATE = `import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    outDir: '../dist',
    emptyOutDir: false,
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
});
`;

export function getDefaultServerEntryTemplate(): string {  return `// 项目后端入口必须直接导出 handle(req, ctx)。
// 注意：这里的 req.path 是平台裁掉 /api/miniprogram/{appId} 之后的子路径。
// 例如外部请求 /api/miniprogram/{appId}/hello，进入这里应匹配 /hello。
// 不要在这里创建 express()/Router()/app.listen()，也不要写完整平台前缀路由。
export async function handle(req, ctx) {
  if (req.path === '/hello' && req.method === 'GET') {
    return {
      status: 200,
      body: {
        ok: true,
        appId: ctx.appId,
        message: 'Hello from custom API',
      },
    };
  }

  return {
    status: 404,
    body: {
      error: 'Custom API not found',
      path: req.path,
      method: req.method,
    },
  };
}
`;
}

export function getServerConfigPath(appId: string): string {
  return path.join(getMiniprogramProjectPaths(appId).serverDir, 'loomcraft.server.json');
}

export function isMiniprogramCustomApiEnabled(appId: string): boolean {
  const paths = getMiniprogramProjectPaths(appId);
  const configPath = getServerConfigPath(appId);
  if (fs.existsSync(configPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as MiniprogramServerConfig;
      return config.enabled === true;
    } catch {
      return false;
    }
  }
  const entryPath = path.join(paths.serverDir, 'index.js');
  if (!fs.existsSync(entryPath)) {
    return false;
  }
  const current = fs.readFileSync(entryPath, 'utf8').trim();
  const defaultTemplate = getDefaultServerEntryTemplate().trim();
  return current !== defaultTemplate;
}

export function ensureMiniprogramRoot(): void {
  if (!fs.existsSync(ROOT_DIR)) {
    fs.mkdirSync(ROOT_DIR, { recursive: true });
  }
}

export function ensureProjectSkeleton(appId: string): MiniprogramProjectPaths {
  ensureMiniprogramRoot();
  const paths = getMiniprogramProjectPaths(appId);
  for (const dir of [paths.rootDir, paths.appDir, paths.docsDir, paths.dataDir, paths.distDir, paths.serverDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  ensureFile(paths.readmePath, `# ${appId}\n\n由 ChatClaw 小程序工具初始化。\n`);
  ensureFile(path.join(paths.docsDir, 'requirement.md'), '# Requirement\n\n');
  ensureFile(path.join(paths.docsDir, 'architecture.md'), '# Architecture\n\n');
  ensureFile(path.join(paths.docsDir, 'database.md'), '# Database\n\n');
  ensureFile(path.join(paths.docsDir, 'api.md'), '# API\n\n');
  ensureFile(path.join(paths.docsDir, 'deploy.md'), '# Deploy\n\n');
  return paths;
}

export function initializeProjectTemplate(input: MiniprogramTemplateInput): MiniprogramProjectPaths {
  const paths = ensureProjectSkeleton(input.appId);
  const displayName = input.name?.trim() || input.appId;
  const prompt = input.prompt?.trim() || '待补充需求';
  const notes = input.notes?.trim() || '无';
  const escapedName = escapeHtml(displayName);
  const escapedPrompt = escapeHtml(prompt);
  const escapedNotes = escapeHtml(notes);

  writeFile(
    paths.readmePath,
    `# ${displayName}

这是一个由 LoomCraft 平台初始化的小程序项目。

## 项目信息

- App ID: \`${input.appId}\`
- 技术栈: Node + Vue + SQLite
- 访问路径: \`/miniprogram/${input.appId}\`
- 项目目录: \`${paths.rootDir}\`

## 当前状态

项目已完成初始化，包含：

- 可直接访问的 \`dist/index.html\` 占位页面
- 基础 Vue 源码目录 \`app/\`
- 需求、架构、数据库、接口、部署文档
- 运行时数据目录 \`data/\`
- 自定义 API 入口目录 \`server/\`

## 初始需求

${prompt}

## 备注

${notes}

## 开发约束

1. 所有代码、文档、构建产物、数据库文件都必须保留在当前项目目录内。
2. 对外访问统一走平台：\`/miniprogram/${input.appId}\`。
3. 项目默认数据接口前缀为：\`/api/miniprogram/${input.appId}\`。
4. 平台内置文件上传接口：\`POST /api/miniprogram/${input.appId}/file/upload\`。
5. 平台内置文件预览/下载接口：\`GET /api/miniprogram/${input.appId}/file/{fileId}\`。
6. 平台内置文件删除接口：\`DELETE /api/miniprogram/${input.appId}/file/{fileId}\`。
   上传请求体示例：
   \`\`\`json
   {
     "file_name": "avatar.png",
     "content_type": "image/png",
     "data": "<base64>"
   }
   \`\`\`
   上传成功响应示例：
   \`\`\`json
   {
     "code": 0,
     "data": {
       "file_id": "uuid.png",
       "file_name": "avatar.png",
       "content_type": "image/png",
       "file_size": 12345,
       "url": "/api/miniprogram/${input.appId}/file/uuid.png",
       "preview_url": "/api/miniprogram/${input.appId}/file/uuid.png",
       "download_url": "/api/miniprogram/${input.appId}/file/uuid.png?download=1",
       "created_at": 1712345678901
     }
   }
   \`\`\`
7. 上述 \`/file/*\` 接口在项目发布且状态为 \`ready\` 后可访问，不检查 token；但浏览器必须先访问当前小程序公开页面以获得小程序会话 Cookie。该 Cookie 的 Path 作用域为 \`/api/miniprogram/${input.appId}/\`，可供后续其他平台保留接口复用，且请求的 \`Referer\` 必须来自当前小程序页面。
8. 项目默认启用自定义 API；如需关闭，可将 \`server/loomcraft.server.json\` 中的 \`enabled\` 设为 \`false\`。
9. 自定义 API 统一从 \`server/index.js\` 导出 \`handle(req, ctx)\`。
10. \`server/index.js\` 内只处理子路径：例如外部 \`/api/miniprogram/${input.appId}/qrcode/generate\`，在后端中应匹配 \`req.path === '/qrcode/generate'\`。
11. 禁止在 \`server/\` 中创建独立 Express/Node 服务，禁止 \`express()\`、\`Router()\`、\`app.listen()\`，也禁止写 \`/api/miniprogram/${input.appId}/...\` 这种全路径路由。
12. 前端功能和页面修改应优先修改 \`app/\`；后端接口和业务逻辑应优先修改 \`server/\`。
13. 前端访问项目后端时，必须统一使用 \`/api/miniprogram/${input.appId}/...\` 前缀，禁止直接写 \`/api/xxx\` 裸路径。
14. 文件列表、业务表关联、权限语义和删除前校验必须由项目自己维护；平台只负责文件上传、文件流返回和物理删除。
15. \`dist/\` 是构建产物目录，默认不作为源码目录直接编辑；修改前端源码后应重新构建生成 \`dist/\`。
16. 若后续由智能体继续完善，需要同步更新 \`README.md\` 和 \`docs/\` 文档。
`,
  );

  writeFile(
    path.join(paths.docsDir, 'requirement.md'),
    `# Requirement

## App Info

- App ID: \`${input.appId}\`
- Name: ${displayName}

## User Prompt

${prompt}

## Notes

${notes}

## Delivery Goal

创建后即可通过浏览器访问，优先适配移动端；后续由智能体在当前目录内持续迭代。
`,
  );

  writeFile(
    path.join(paths.docsDir, 'architecture.md'),
    `# Architecture

## Stack

- Frontend: Vue 3
- Runtime access: Gateway static hosting from \`dist/\`
- Backend: Custom API worker from \`server/\`

## Suggested Structure

- \`app/\`: Node + Vue 源码与构建配置
- \`dist/\`: 可直接被平台托管访问的静态产物
- \`data/\`: 项目运行数据目录（按需使用）
- \`server/\`: 项目自定义 API 入口与后端逻辑
- \`docs/\`: 项目文档

## Notes

初始化阶段已提供一个可访问的静态预览页，后续可替换为正式构建结果。前端源码应维护在 \`app/\`，后端源码应维护在 \`server/\`，\`dist/\` 仅作为构建产物目录使用。项目后端不要创建独立 Express 服务，而应直接在 \`server/index.js\` 的 \`handle(req, ctx)\` 中按 \`req.path\` 子路径处理请求。
`,
  );

  writeFile(
    path.join(paths.docsDir, 'database.md'),
    `# Database

## Data Directory

- 项目运行数据默认放在 \`data/\`
- 如需附件上传，平台会把文件物理存储到 \`data/files/\`
- 平台不再为小程序提供内置表结构或默认 CRUD 接口
- 如需存储数据，请在项目自定义 API 中自行定义文件、SQLite 或其他存储方案

## Constraint

如需扩展数据结构，数据库文件必须保留在当前项目目录内。若使用平台内置文件上传能力，项目自身仍需保存文件元数据、业务表关联和删除语义。
`,
  );

  writeFile(
    path.join(paths.docsDir, 'api.md'),
    `# API

## Custom API Entry

- \`server/index.js\` 必须导出 \`handle(req, ctx)\`
- \`server/loomcraft.server.json\` 默认 \`enabled=true\`，项目后端 worker 会随自定义接口一起启用
- 项目自定义接口统一挂在 \`/api/miniprogram/${input.appId}/*\`
- 平台保留接口优先级高于项目自定义接口
- 传入 \`handle(req, ctx)\` 的 \`req.path\` 已去掉前缀 \`/api/miniprogram/${input.appId}\`
- 例如外部请求 \`POST /api/miniprogram/${input.appId}/qrcode/generate\`，后端中应匹配 \`req.method === 'POST' && req.path === '/qrcode/generate'\`
- 禁止在 \`server/index.js\` 中使用 \`express()\`、\`Router()\`、\`app.listen()\` 或写完整平台路径

## Frontend Call Rule

- 前端请求项目后端时，必须使用 \`/api/miniprogram/${input.appId}/...\`
- 推荐在前端维护：\`const baseApi = '/api/miniprogram/${input.appId}'\`
- 自定义接口应写成：\`fetch(baseApi + '/parse')\`
- 禁止直接写：\`fetch('/api/parse')\`
- 平台保留文件接口统一走：\`baseApi + '/file/...'\`
- 上传接口：\`POST baseApi + '/file/upload'\`
- 文件预览：\`GET baseApi + '/file/{fileId}'\`
- 文件下载：\`GET baseApi + '/file/{fileId}?download=1'\`
- 文件物理删除：\`DELETE baseApi + '/file/{fileId}'\`
- 上传请求体 JSON 示例：
  \`\`\`json
  {
    "file_name": "avatar.png",
    "content_type": "image/png",
    "data": "<base64>"
  }
  \`\`\`
- 上传成功响应 JSON 示例：
  \`\`\`json
  {
    "code": 0,
    "data": {
      "file_id": "uuid.png",
      "file_name": "avatar.png",
      "content_type": "image/png",
      "file_size": 12345,
      "url": "/api/miniprogram/${input.appId}/file/uuid.png",
      "preview_url": "/api/miniprogram/${input.appId}/file/uuid.png",
      "download_url": "/api/miniprogram/${input.appId}/file/uuid.png?download=1",
      "created_at": 1712345678901
    }
  }
  \`\`\`
- 上述 \`/file/*\` 接口在项目为 \`ready\` 时可访问，不检查 token；但浏览器必须先访问当前小程序公开页面以获得小程序会话 Cookie。该 Cookie 的 Path 作用域为 \`/api/miniprogram/${input.appId}/\`，且请求的 \`Referer\` 必须来自当前小程序页面
- 上传成功后，项目自身必须保存 \`file_id\`、\`file_name\`、\`content_type\`、\`file_size\`、\`url\` 等元数据，用于列表、业务关联和后续删除
- \`/file/*\` 属于平台保留能力，不需要在 \`server/index.js\` 中重复实现

## Public Entry

- \`GET /miniprogram/${input.appId}\`

## Notes

当前默认模板支持公开访问，前端应优先使用当前平台下的统一接口前缀访问项目后端；若需要登录、鉴权、会话能力，应由项目自身在 \`server/\` 中维护。不要直接修改 \`dist/\` 来实现前端功能变更，也不要绕开 \`/api/miniprogram/${input.appId}/...\` 前缀。\`/file/*\` 接口在项目为 \`ready\` 时可访问，不检查 token；但浏览器必须先访问当前小程序公开页面以获得小程序会话 Cookie。该 Cookie 的 Path 作用域为 \`/api/miniprogram/${input.appId}/\`，且请求的 \`Referer\` 必须来自当前小程序页面。文件管理列表、业务表关联和删除前校验应由项目自己的后端或数据库维护，平台只负责文件上传、文件流返回和物理删除。
`,
  );

  writeFile(
    path.join(paths.docsDir, 'deploy.md'),
    `# Deploy

## Public URL

\`/miniprogram/${input.appId}\`

## Delivery Rule

1. 平台直接托管 \`dist/\` 目录。
2. 前端源码应优先维护在 \`app/\`，不要直接编辑 \`dist/\`。
3. 若修改前端源码，需要同步生成或更新 \`dist/\`。
4. 所有依赖、构建配置和项目文件必须留在当前项目目录中。
`,
  );

  writeFile(
    path.join(paths.serverDir, 'package.json'),
    `{
  "name": "${sanitizePackageName(input.appId)}-server",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "check": "node index.js"
  },
  "dependencies": {}
}
`,
  );

  writeFile(
    path.join(paths.serverDir, 'loomcraft.server.json'),
    `{
  "enabled": true
}
`,
  );

  writeFile(
    path.join(paths.serverDir, 'index.js'),
    getDefaultServerEntryTemplate(),
  );

  writeFile(
    path.join(paths.appDir, 'package.json'),
    `{
  "name": "${sanitizePackageName(input.appId)}",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  },
  "dependencies": {
    "vue": "^3.5.13"
  },
  "devDependencies": {
    "@vitejs/plugin-vue": "^5.2.1",
    "vite": "^6.0.0"
  }
}
`,
  );

  writeFile(
    path.join(paths.appDir, 'vite.config.js'),
    DEFAULT_VITE_CONFIG_TEMPLATE,
  );

  writeFile(
    path.join(paths.appDir, 'index.html'),
    `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapedName}</title>
    <script type="module" src="/src/main.js"></script>
  </head>
  <body>
    <div id="app"></div>
  </body>
</html>
`,
  );

  ensureDir(path.join(paths.appDir, 'src'));
  writeFile(
    path.join(paths.appDir, 'src', 'utils', 'api.js'),
    `export const APP_ID = '${input.appId}';
export const BASE_API = '/api/miniprogram/' + APP_ID;

export async function apiRequest(subPath, options = {}) {
  const normalized = subPath.startsWith('/') ? subPath : '/' + subPath;
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body && typeof body === 'object' && !(body instanceof FormData)) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(BASE_API + normalized, { ...options, headers, body });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw new Error((data && (data.error || data.message)) || ('请求失败 (' + res.status + ')'));
  }
  return data;
}

export const apiGet = (subPath) => apiRequest(subPath, { method: 'GET' });
export const apiPost = (subPath, body) => apiRequest(subPath, { method: 'POST', body });
export const apiPut = (subPath, body) => apiRequest(subPath, { method: 'PUT', body });
export const apiDelete = (subPath) => apiRequest(subPath, { method: 'DELETE' });
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'styles', 'base.css'),
    `:root {
  --lc-bg: #070d1d;
  --lc-surface: rgba(15, 23, 42, 0.82);
  --lc-border: rgba(148, 163, 184, 0.22);
  --lc-text: #f8fafc;
  --lc-muted: #94a3b8;
  --lc-primary: #38bdf8;
  --lc-accent: #6366f1;
  --lc-success: #34d399;
  --lc-danger: #fb7185;
  --lc-radius: 14px;
}
.lc-card {
  background: var(--lc-surface);
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  padding: 16px;
  backdrop-filter: blur(10px);
}
.lc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 9px 16px;
  border-radius: 10px;
  border: 1px solid var(--lc-border);
  background: rgba(30, 41, 59, 0.72);
  color: var(--lc-text);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 0.14s ease, opacity 0.14s ease;
}
.lc-btn:active { transform: scale(0.97); }
.lc-btn-primary {
  border-color: transparent;
  background: linear-gradient(135deg, var(--lc-accent), var(--lc-primary));
  color: #ffffff;
}
.lc-input {
  width: 100%;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--lc-border);
  background: rgba(2, 6, 23, 0.65);
  color: var(--lc-text);
  font-size: 14px;
  outline: none;
}
.lc-input:focus { border-color: var(--lc-primary); }
.lc-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(56, 189, 248, 0.15);
  color: #7dd3fc;
}
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'main.js'),
    `import { createApp } from 'vue';
import App from './App.vue';
import './styles/base.css';
import './style.css';

createApp(App).mount('#app');
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'App.vue'),
    `<script setup>
import { onMounted, reactive } from 'vue';

const appId = '${input.appId}';
const name = '${escapeJsString(displayName)}';
const prompt = '${escapeJsString(prompt)}';
const notes = '${escapeJsString(notes)}';
const baseApi = '/api/miniprogram/' + appId;

const state = reactive({
  loading: false,
  error: '',
  response: null,
});

async function callHello() {
  state.loading = true;
  state.error = '';
  try {
    const response = await fetch(baseApi + '/hello');
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || '调用失败');
    }
    state.response = result;
  } catch (error) {
    state.error = error.message || '调用失败';
  } finally {
    state.loading = false;
  }
}

onMounted(async () => {
  try {
    await callHello();
  } catch (error) {
    state.error = error.message || '初始化失败';
  }
});
</script>

<template>
  <main class="page">
    <section class="hero">
      <p class="badge">ChatClaw Mini Program</p>
      <h1>{{ name }}</h1>
      <p class="summary">项目已初始化。平台不再提供内置数据接口，当前页面只演示如何调用项目自定义 API。</p>
    </section>

    <section class="grid">
      <article class="card">
        <h2>初始需求</h2>
        <p>{{ prompt }}</p>
      </article>
      <article class="card">
        <h2>访问信息</h2>
        <ul>
          <li>App ID: {{ appId }}</li>
          <li>入口路径: /miniprogram/{{ appId }}</li>
          <li>示例接口: /api/miniprogram/{{ appId }}/hello</li>
          <li>文件上传: /api/miniprogram/{{ appId }}/file/upload</li>
        </ul>
      </article>
    </section>

    <section class="card">
      <div class="section-head">
        <div>
          <h2>自定义 API 示例</h2>
          <p class="hint">默认模板只保留自定义后端能力。请在 \`server/index.js\` 中扩展业务接口。</p>
        </div>
        <button class="ghost-button" type="button" @click="callHello">重新调用</button>
      </div>
      <div class="actions">
        <button class="primary-button" type="button" :disabled="state.loading" @click="callHello">
          {{ state.loading ? '调用中...' : '调用 /hello' }}
        </button>
        <p class="hint">备注：{{ notes }}</p>
      </div>
      <p v-if="state.error" class="error">{{ state.error }}</p>
      <pre class="empty-state">{{ state.response ? JSON.stringify(state.response, null, 2) : '等待调用结果...' }}</pre>
    </section>
  </main>
</template>
`,
  );

  writeFile(
    path.join(paths.appDir, 'src', 'style.css'),
    `:root {
  color-scheme: light;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', sans-serif;
  background: #f4f7fb;
  color: #162033;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  min-height: 100vh;
  background:
    radial-gradient(circle at top right, rgba(29, 122, 255, 0.16), transparent 28%),
    linear-gradient(180deg, #f8fbff 0%, #eef3f8 100%);
}

.page {
  max-width: 960px;
  margin: 0 auto;
  padding: 24px 16px 40px;
}

.hero {
  padding: 24px;
  border-radius: 24px;
  background: linear-gradient(135deg, #0f5bd8, #28a7ff);
  color: #fff;
  box-shadow: 0 20px 40px rgba(22, 57, 115, 0.18);
}

.badge {
  display: inline-block;
  margin: 0 0 12px;
  padding: 6px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  font-size: 12px;
}

h1,
h2,
p,
ul {
  margin: 0;
}

.summary {
  margin-top: 12px;
  line-height: 1.6;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 16px;
  margin-top: 16px;
}

.card {
  margin-top: 16px;
  padding: 20px;
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.88);
  box-shadow: 0 12px 30px rgba(47, 71, 112, 0.1);
  backdrop-filter: blur(10px);
}

.card p,
.card li {
  margin-top: 10px;
  line-height: 1.7;
  color: #41506a;
}

.card ul {
  padding-left: 18px;
}

.section-head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}

.hint {
  margin-top: 8px;
  color: #64748b;
  font-size: 14px;
}

.form-grid {
  display: grid;
  gap: 14px;
  margin-top: 18px;
}

.field {
  display: grid;
  gap: 8px;
  font-size: 14px;
  color: #334155;
}

.required {
  margin-left: 4px;
  color: #dc2626;
  font-style: normal;
}

.field input,
.field textarea {
  width: 100%;
  border: 1px solid #d7dfeb;
  border-radius: 14px;
  padding: 12px 14px;
  font: inherit;
  background: #f8fbff;
}

.switch-field {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
}

.actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-top: 16px;
}

.primary-button,
.ghost-button,
.danger-button {
  border: none;
  border-radius: 999px;
  padding: 10px 16px;
  font: inherit;
  cursor: pointer;
}

.button-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.primary-button {
  background: #2563eb;
  color: #fff;
}

.ghost-button {
  background: #e8f0ff;
  color: #2563eb;
}

.danger-button {
  background: #fee2e2;
  color: #dc2626;
}

.primary-button:disabled,
.danger-button:disabled {
  opacity: 0.6;
  cursor: default;
}

.count {
  color: #2563eb;
  font-size: 14px;
  font-weight: 600;
}

.record-list {
  display: grid;
  gap: 12px;
  margin-top: 18px;
}

.record-item {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  align-items: flex-start;
  padding: 16px;
  border-radius: 18px;
  background: #f8fbff;
}

.record-main h3 {
  margin: 0;
  font-size: 16px;
}

.record-main p {
  margin-top: 8px;
}

.empty-state {
  margin-top: 18px;
  padding: 20px;
  border-radius: 18px;
  text-align: center;
  color: #64748b;
  background: #f8fbff;
}

.error {
  margin-top: 14px;
  color: #dc2626;
}

@media (max-width: 640px) {
  .actions,
  .section-head,
  .record-item {
    flex-direction: column;
  }

  .button-row,
  .primary-button,
  .ghost-button,
  .danger-button {
    width: 100%;
  }
}
`,
  );

  writeFile(
    path.join(paths.distDir, 'index.html'),
    `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapedName} · 织机智造 AI 小程序</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif;
        background:
          radial-gradient(640px 360px at 12% 0%, rgba(99, 102, 241, 0.24), transparent 62%),
          radial-gradient(560px 360px at 90% 100%, rgba(6, 182, 212, 0.2), transparent 62%),
          #070c1a;
        color: #f8fafc;
      }
      .page {
        max-width: 820px;
        margin: 0 auto;
        padding: 24px 16px 40px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .hero {
        padding: 24px;
        border-radius: 20px;
        background: linear-gradient(135deg, rgba(30, 41, 59, 0.92), rgba(15, 23, 42, 0.96));
        border: 1px solid rgba(129, 140, 248, 0.34);
        box-shadow: 0 20px 48px rgba(2, 6, 23, 0.48);
      }
      .badge-row {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        margin-bottom: 12px;
      }
      .pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 600;
        background: rgba(99, 102, 241, 0.18);
        border: 1px solid rgba(129, 140, 248, 0.35);
        color: #c7d2fe;
      }
      .pill-live {
        background: rgba(6, 182, 212, 0.16);
        border-color: rgba(34, 211, 238, 0.42);
        color: #67e8f9;
      }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #22d3ee;
        box-shadow: 0 0 10px #22d3ee;
        animation: pulse 1.4s ease-in-out infinite;
      }
      @keyframes pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.45; transform: scale(0.8); }
      }
      h1 {
        margin: 0 0 8px;
        font-size: 24px;
        line-height: 1.3;
        color: #ffffff;
        word-break: break-word;
      }
      .hero-sub {
        margin: 0;
        font-size: 13.5px;
        color: #cbd5e1;
        line-height: 1.65;
      }
      .info-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
        gap: 10px;
      }
      .info-card {
        padding: 14px 16px;
        border-radius: 14px;
        background: rgba(15, 23, 42, 0.84);
        border: 1px solid rgba(148, 163, 184, 0.18);
      }
      .info-label {
        font-size: 11.5px;
        color: #94a3b8;
        margin-bottom: 6px;
      }
      .info-val {
        font-size: 13.5px;
        font-weight: 700;
        color: #f1f5f9;
        word-break: break-all;
      }
      .card {
        padding: 18px 20px;
        border-radius: 16px;
        background: rgba(15, 23, 42, 0.84);
        border: 1px solid rgba(148, 163, 184, 0.18);
      }
      .card h2 {
        margin: 0 0 10px;
        font-size: 14.5px;
        color: #e2e8f0;
      }
      .muted {
        margin: 0;
        font-size: 13px;
        color: #cbd5e1;
        line-height: 1.7;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .steps {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 8px;
      }
      .step {
        padding: 10px 12px;
        border-radius: 12px;
        background: rgba(30, 41, 59, 0.6);
        border: 1px solid rgba(148, 163, 184, 0.16);
        font-size: 12px;
        color: #94a3b8;
      }
      .step strong {
        display: block;
        margin-bottom: 3px;
        color: #e2e8f0;
        font-size: 12.5px;
      }
      .step.done {
        border-color: rgba(16, 185, 129, 0.42);
        background: rgba(16, 185, 129, 0.12);
      }
      .step.done strong { color: #34d399; }
      .step.active {
        border-color: rgba(56, 189, 248, 0.48);
        background: rgba(56, 189, 248, 0.12);
      }
      .step.active strong { color: #38bdf8; }
      .api-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .api-btn {
        border: 1px solid rgba(129, 140, 248, 0.4);
        background: rgba(99, 102, 241, 0.18);
        color: #c7d2fe;
        border-radius: 10px;
        padding: 7px 14px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .api-btn:disabled { opacity: 0.6; cursor: default; }
      code {
        padding: 2px 6px;
        border-radius: 6px;
        background: rgba(30, 41, 59, 0.9);
        color: #7dd3fc;
        font-size: 12px;
      }
      .resp-box {
        margin: 10px 0 0;
        padding: 10px 12px;
        border-radius: 10px;
        background: #020617;
        border: 1px solid rgba(148, 163, 184, 0.16);
        color: #94a3b8;
        font-size: 12px;
        overflow-x: auto;
      }
      .error { margin: 8px 0 0; color: #fda4af; font-size: 12.5px; }
      .footer {
        text-align: center;
        font-size: 11.5px;
        color: #64748b;
        margin-top: 4px;
      }
    </style>
  </head>
  <body>
    <main class="page">
      <section class="hero">
        <div class="badge-row">
          <span class="pill">AI 全栈小程序</span>
          <span class="pill pill-live"><span class="dot"></span><span>项目基座已创建 · AI 正在开发中</span></span>
        </div>
        <h1>${escapedName}</h1>
        <p class="hero-sub">项目骨架与独立运行环境已初始化完成。智能体正在编写前后端源码、执行静态规范门禁与 Vite 构建，构建完成后此预览将自动刷新为正式应用界面。</p>
      </section>

      <section class="info-grid">
        <div class="info-card">
          <div class="info-label">项目名称</div>
          <div class="info-val">${escapedName}</div>
        </div>
        <div class="info-card">
          <div class="info-label">项目 ID</div>
          <div class="info-val">${input.appId}</div>
        </div>
        <div class="info-card">
          <div class="info-label">技术基座</div>
          <div class="info-val">Vue 3 + Node Worker + SQLite</div>
        </div>
        <div class="info-card">
          <div class="info-label">访问路径</div>
          <div class="info-val">/miniprogram/${input.appId}/</div>
        </div>
      </section>

      <section class="card">
        <h2>自动化研发流水线</h2>
        <div class="steps">
          <div class="step done"><strong>1. 基座初始化完成</strong>目录、文档与 Worker 就绪</div>
          <div class="step active"><strong>2. 源码编写中</strong>app/ 与 server/ 实现</div>
          <div class="step"><strong>3. 静态规范门禁</strong>8 项工程质量校验</div>
          <div class="step"><strong>4. 自动构建刷新</strong>打包产物并同步预览</div>
        </div>
      </section>

      <section class="card">
        <h2>当前需求目标</h2>
        <p class="muted">${escapedPrompt}</p>
        ${notes && notes !== '无' ? `<p class="muted" style="margin-top: 10px; color: #94a3b8; font-size: 12px;">补充备注：${escapedNotes}</p>` : ''}
      </section>

      <section class="card">
        <div class="api-row">
          <div>
            <h2 style="margin-bottom: 4px;">独立后端接口连通性</h2>
            <p class="muted" style="font-size: 12px; color: #94a3b8;">接口前缀 <code>/api/miniprogram/${input.appId}/*</code></p>
          </div>
          <button id="callButton" class="api-btn" type="button">测试 /hello 接口</button>
          <button id="callPrimaryButton" class="api-btn" type="button" style="display: none;">测试 /hello</button>
        </div>
        <p id="errorText" class="error" hidden></p>
        <pre id="responseBox" class="resp-box">点击右上角按钮可验证独立 Worker 后端连通性...</pre>
      </section>

      <div class="footer">织机智造 · LoomCraft AI 全栈小程序沙箱预览</div>
    </main>
    <script>
      const baseApi = '/api/miniprogram/${input.appId}';
      const elements = {
        call: document.getElementById('callButton'),
        primaryCall: document.getElementById('callPrimaryButton'),
        error: document.getElementById('errorText'),
        response: document.getElementById('responseBox'),
      };
      let loading = false;

      function setError(message) {
        if (!message) {
          elements.error.hidden = true;
          elements.error.textContent = '';
          return;
        }
        elements.error.hidden = false;
        elements.error.textContent = message;
      }

      function setLoading(nextLoading) {
        loading = nextLoading;
        elements.call.disabled = nextLoading;
        elements.primaryCall.disabled = nextLoading;
        elements.call.textContent = nextLoading ? '调用中...' : '调用 /hello';
        elements.primaryCall.textContent = nextLoading ? '调用中...' : '调用 /hello';
      }

      async function callHello() {
        setError('');
        setLoading(true);
        try {
          const response = await fetch(baseApi + '/hello');
          const result = await response.json();
          if (!response.ok) {
            throw new Error(result.error || '调用失败');
          }
          elements.response.textContent = JSON.stringify(result, null, 2);
        } catch (error) {
          setError(error.message || '调用失败');
        } finally {
          setLoading(false);
        }
      }

      elements.call.addEventListener('click', callHello);
      elements.primaryCall.addEventListener('click', callHello);
      Promise.resolve().then(callHello).catch((error) => setError(error.message || '初始化失败'));
    </script>
  </body>
</html>
`,
  );

  return paths;
}

function ensureFile(filePath: string, content: string): void {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, content, 'utf8');
  }
}

function writeFile(filePath: string, content: string): void {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, 'utf8');
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function sanitizePackageName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-_]/g, '-');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJsString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

export function assertPathInsideProject(appId: string, targetPath: string): string {
  const projectDir = path.resolve(getMiniprogramProjectDir(appId));
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget !== projectDir && !resolvedTarget.startsWith(`${projectDir}${path.sep}`)) {
    throw new Error(`Path escapes project directory: ${targetPath}`);
  }
  return resolvedTarget;
}

/** Never browsable: huge trees, VCS metadata, dotfiles. */
const LIST_BLOCKED_SEGMENTS = new Set(['node_modules', '.git']);
const MAX_LIST_SUBDIR_DEPTH = 8;

/**
 * Normalizes a `list_files` subdir argument.
 *
 * The gallery templates keep real source under nested paths (`app/src/scene/...`),
 * so the previous one-level whitelist made `list_files` fail with
 * `Unsupported subdir: app/src` and left the agent blind to its own project layout.
 *
 * A top-level whitelist turned out to be wrong twice over: scene projects also
 * ship `src/` and `renders/` at the root, so the agent got
 * `Unsupported subdir: renders`. Everything under the project root *is* project
 * content — `assertPathInsideProject` already fences the traversal — so only the
 * genuinely dangerous segments are rejected now.
 */
function normalizeListSubdir(subdir: string): string {
  const raw = String(subdir || '').trim();
  if (!raw) return '';
  if (raw.includes('\0')) throw new Error(`Unsupported subdir: ${subdir}`);
  // Windows drive letters have no meaning here; POSIX absolute paths are treated
  // as project-relative (a long-standing contract: `/app/src/` means `app/src`).
  // `assertPathInsideProject` still fences whatever comes out of this function.
  if (/^[a-zA-Z]:/.test(raw)) {
    throw new Error(`Unsupported subdir: ${subdir}`);
  }
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  const segments = cleaned.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`Unsupported subdir: ${subdir}`);
  }
  if (segments.length > MAX_LIST_SUBDIR_DEPTH) {
    throw new Error(`Unsupported subdir: ${subdir}`);
  }
  if (segments.some((segment) => LIST_BLOCKED_SEGMENTS.has(segment) || segment.startsWith('.'))) {
    throw new Error(`Unsupported subdir: ${subdir}`);
  }
  return segments.join('/');
}

export function listProjectFiles(appId: string, subdir = ''): Array<{ path: string; type: 'file' | 'dir' }> {
  const paths = getMiniprogramProjectPaths(appId);
  const normalized = normalizeListSubdir(subdir);
  const baseDir = normalized ? path.join(paths.rootDir, normalized) : paths.rootDir;
  const safeBase = assertPathInsideProject(appId, baseDir);
  if (!fs.existsSync(safeBase)) return [];
  return fs.readdirSync(safeBase, { withFileTypes: true }).map((entry) => ({
    path: normalized ? path.posix.join(normalized, entry.name) : entry.name,
    type: entry.isDirectory() ? 'dir' : 'file',
  }));
}

const BLOCKED_DIR_NAMES = new Set([
  '.git',
  '.DS_Store',
  'dist',
  'node_modules',
]);

const MAX_EDITABLE_FILE_SIZE = 1024 * 1024;

/**
 * 源码速览面板与智能体工具共用同一套路径策略（`project-path-policy.ts`）。
 * 否则会出现「面板能打开 docs/api.md、智能体却被告知禁止访问」的口径分裂。
 */
export interface ProjectPathAccessContext {
  isSuperAdmin: boolean;
}

function assertProjectPathAllowed(
  relPath: string,
  access: ProjectPathAccessContext,
  mode: 'read' | 'write',
): void {
  const reason = projectDenyReason(relPath, access, mode);
  if (reason) throw new ProjectPathDeniedError(reason);
}

function normalizeProjectRelativePath(filePath: string): string {
  const normalized = path.posix.normalize(filePath.trim().replace(/\\/g, '/'));
  if (!normalized || normalized === '.' || normalized === '/') {
    throw new Error('File path is required');
  }
  if (normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    throw new Error(`Invalid file path: ${filePath}`);
  }
  return normalized.replace(/^\/+/, '');
}

function assertNoBlockedPathSegment(relativePath: string): void {
  const segments = relativePath.split('/').filter(Boolean);
  if (
    segments.some(
      (segment) => BLOCKED_DIR_NAMES.has(segment) || segment.startsWith('.'),
    )
  ) {
    throw new Error(`Unsupported file path: ${relativePath}`);
  }
}

export function resolveProjectFilePath(appId: string, filePath: string): string {
  const relativePath = normalizeProjectRelativePath(filePath);
  assertNoBlockedPathSegment(relativePath);
  return assertPathInsideProject(
    appId,
    path.join(getMiniprogramProjectDir(appId), relativePath),
  );
}

function isLikelyBinary(buffer: Buffer): boolean {
  const sampleLength = Math.min(buffer.length, 1024);
  for (let i = 0; i < sampleLength; i += 1) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

function buildProjectTree(
  appId: string,
  currentDir: string,
  relativeDir: string,
): ProjectFileTreeNode[] {
  const safeDir = assertPathInsideProject(appId, currentDir);
  if (!fs.existsSync(safeDir)) {
    return [];
  }

  const entries = fs.readdirSync(safeDir, { withFileTypes: true })
    .filter(
      (entry) =>
          !BLOCKED_DIR_NAMES.has(entry.name) && !entry.name.startsWith('.'),
    )
    .sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

  return entries.map((entry) => {
    const entryPath = relativeDir
      ? path.posix.join(relativeDir, entry.name)
      : entry.name;
    if (entry.isDirectory()) {
      return {
        name: entry.name,
        path: entryPath,
        type: 'dir' as const,
        children: buildProjectTree(
          appId,
          path.join(safeDir, entry.name),
          entryPath,
        ),
      };
    }
    return {
      name: entry.name,
      path: entryPath,
      type: 'file' as const,
    };
  });
}

export function getProjectFileTree(appId: string): ProjectFileTreeNode[] {
  return buildProjectTree(appId, getMiniprogramProjectDir(appId), '');
}

export function readProjectTextFile(
  appId: string,
  filePath: string,
  access: ProjectPathAccessContext = { isSuperAdmin: false },
): ProjectTextFile {
  const normalizedPath = normalizeProjectRelativePath(filePath);
  assertProjectPathAllowed(normalizedPath, access, 'read');
  const resolvedPath = resolveProjectFilePath(appId, normalizedPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`File not found: ${normalizedPath}`);
  }
  const stat = fs.statSync(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${normalizedPath}`);
  }
  if (stat.size > MAX_EDITABLE_FILE_SIZE) {
    throw new Error(`File is too large to edit: ${normalizedPath}`);
  }
  const buffer = fs.readFileSync(resolvedPath);
  if (isLikelyBinary(buffer)) {
    throw new Error(`Binary file is not supported: ${normalizedPath}`);
  }
  return {
    path: normalizedPath,
    content: buffer.toString('utf8'),
    size: stat.size,
    updatedAt: stat.mtimeMs,
  };
}

export function writeProjectTextFile(
  appId: string,
  filePath: string,
  content: string,
  access: ProjectPathAccessContext = { isSuperAdmin: false },
): ProjectTextFile {
  const normalizedPath = normalizeProjectRelativePath(filePath);
  assertProjectPathAllowed(normalizedPath, access, 'write');
  const resolvedPath = resolveProjectFilePath(appId, normalizedPath);
  const existing = fs.existsSync(resolvedPath) ? fs.statSync(resolvedPath) : null;
  if (existing && !existing.isFile()) {
    throw new Error(`Not a file: ${normalizedPath}`);
  }
  ensureDir(path.dirname(resolvedPath));
  fs.writeFileSync(resolvedPath, content, 'utf8');
  return readProjectTextFile(appId, normalizedPath, access);
}
