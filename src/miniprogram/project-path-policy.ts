import { PathSandboxError } from '../engine/tools/path-guard.js';

/**
 * Single source of truth for "which project paths may an agent or the source
 * viewer touch" (doc 04 §3.2).
 *
 * Two callers used to keep their own allowlists — the agent's `file-ops` and the
 * preview panel's `storage.readProjectTextFile` — and they drifted apart: the
 * panel could open `docs/api.md` and `data/scene-config.json` while the agent was
 * told "禁止访问". Same file, two verdicts, and the agent had no way to know why.
 *
 * The policy is expressed as three intents rather than one blacklist:
 *   - build artifacts / dependencies: never read, written only by the build step;
 *   - runtime assets (sqlite, uploads): irreplaceable user data, never touched;
 *   - design data (`data/*.json` shipped by the project bases): readable, and
 *     writable for the four files that must stay in sync with their `app/` twin.
 */

export type ProjectPathMode = 'read' | 'write' | 'delete';

export interface ProjectPathPolicyContext {
  isSuperAdmin: boolean;
}

/** 策略拒绝（不是服务器故障）：HTTP 层据此返回 403 而不是 500，面板也能直接提示原因。 */
export class ProjectPathDeniedError extends Error {
  readonly code = 'PROJECT_PATH_DENIED';

  constructor(message: string) {
    super(message);
    this.name = 'ProjectPathDeniedError';
  }
}

/**
 * 基座设计数据：create 时生成，且要求与 app/ 内副本保持一致（scene3d / dashboard /
 * slides / promo 的构建校验会比对两份）。允许改内容，但不允许删除。
 */
export const DESIGN_DATA_FILES: readonly string[] = [
  'data/scene-config.json',
  'data/dataset.json',
  'data/slides.json',
  'data/storyboard.json',
];

/** 构建产物与依赖：只由 build 流程产生，源码侧读写删一律拒绝。 */
const BUILD_OUTPUT_DIRS = ['dist/', 'node_modules/', 'releases/', '.git/'];

/** 运行时资产：数据库文件与上传附件，属于不可再生数据。 */
const RUNTIME_DATA_DIRS = ['data/files/', 'data/uploads/'];
const RUNTIME_DATA_FILE = /^data\/(?:[^/]+\/)*[^/]+\.(?:db|sqlite|sqlite3)(?:-(?:wal|shm))?$/i;

/** data/ 下允许读取的文本配置（二进制资产只能通过列表工具确认存在）。 */
const TEXT_FILE = /\.(?:json|md|markdown|txt|csv|tsv|js|mjs|cjs|ts|vue|css|scss|html|yml|yaml|xml|svg|sql|sh|py)$/i;

const READ_PREFIXES = ['app/', 'server/', 'docs/', 'data/', 'README.md'];
const WRITE_PREFIXES = ['app/src/', 'app/public/', 'app/index.html', 'server/'];
const ADMIN_ONLY_PATHS = [
  'app/vite.config.js',
  'app/vite.config.ts',
  'app/vite.config.mjs',
  'app/package.json',
];

export function normalizeProjectRelPath(raw: string): string {
  const value = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!value) throw new PathSandboxError('path 不能为空');
  if (value.startsWith('/')) throw new PathSandboxError('path 必须是项目内相对路径');
  if (value.includes('\0')) throw new PathSandboxError('path 包含非法字符');
  return value;
}

function matchesPrefix(relPath: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) =>
    prefix.endsWith('/') ? relPath.startsWith(prefix) : relPath === prefix || relPath.startsWith(`${prefix}/`),
  );
}

function hasHiddenSegment(relPath: string): boolean {
  return relPath.split('/').some((segment) => segment.startsWith('.') && segment.length > 1);
}

function isRuntimeData(relPath: string): boolean {
  return matchesPrefix(relPath, RUNTIME_DATA_DIRS) || RUNTIME_DATA_FILE.test(relPath);
}

/**
 * Returns null when the operation is allowed, or an actionable reason when not.
 * Messages keep the actionable hint the agent needs: it only knows what to do
 * differently if the denial says where the legal alternative lives.
 */
export function projectDenyReason(
  relPathRaw: string,
  ctx: ProjectPathPolicyContext,
  mode: ProjectPathMode,
): string | null {
  const relPath = normalizeProjectRelPath(relPathRaw);

  if (hasHiddenSegment(relPath)) {
    return `隐藏文件与密钥不参与项目读写：${relPath}`;
  }
  if (matchesPrefix(relPath, BUILD_OUTPUT_DIRS)) {
    return `构建产物与依赖目录不参与读写，产物请通过 loomcraft_miniprogram.build 生成：${relPath}`;
  }
  if (isRuntimeData(relPath)) {
    return `数据库与上传附件属于不可再生资产，禁止读写：${relPath}（如需对业务数据操作，请在 server/index.js 中通过自定义 API 处理）`;
  }

  if (mode === 'read') {
    if (relPath.startsWith('data/') && !TEXT_FILE.test(relPath)) {
      return `data/ 下仅允许读取文本配置（如 *.json / *.md），二进制资产请用 list 类动作确认：${relPath}`;
    }
    if (!matchesPrefix(relPath, READ_PREFIXES)) {
      return `仅允许读取 app/**、server/**、docs/**、data/（文本配置）与 README.md：${relPath}`;
    }
    return null;
  }

  if (mode === 'delete') {
    if (relPath.startsWith('data/')) {
      return `data/ 下的文件属于项目资产，禁止删除：${relPath}`;
    }
    if (relPath.startsWith('docs/')) {
      return `docs/ 下的说明文档禁止删除：${relPath}`;
    }
    return null;
  }

  // write
  if (ADMIN_ONLY_PATHS.includes(relPath)) {
    // 构建配置只留给超管维护；普通项目 owner 一律拒绝。超管写入后仍会经过
    // build 阶段的 enforceSafeBuildTemplate 归一化，不会把自定义脚本带进构建。
    return ctx.isSuperAdmin
      ? null
      : `非管理员禁止改写构建配置：${relPath}（如需新增依赖请联系管理员在共享依赖池中审核放行）`;
  }
  if (relPath.startsWith('data/')) {
    return DESIGN_DATA_FILES.includes(relPath)
      ? null
      : `data/ 仅允许写入基座设计配置（${DESIGN_DATA_FILES.map((file) => file.slice('data/'.length)).join(' / ')}）：${relPath}`;
  }
  if (relPath.startsWith('docs/')) {
    return relPath.toLowerCase().endsWith('.md') ? null : `docs/ 仅允许写入 Markdown 文档：${relPath}`;
  }
  if (!matchesPrefix(relPath, WRITE_PREFIXES)) {
    return `仅允许写入 app/src/**、app/public/**、app/index.html 与 server/**：${relPath}`;
  }
  return null;
}

export function isProjectPathReadable(relPath: string, ctx: ProjectPathPolicyContext): boolean {
  return projectDenyReason(relPath, ctx, 'read') === null;
}

export function isProjectPathWritable(relPath: string, ctx: ProjectPathPolicyContext): boolean {
  return projectDenyReason(relPath, ctx, 'write') === null;
}
