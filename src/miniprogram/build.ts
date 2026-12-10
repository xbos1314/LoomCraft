import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveChatClawStateDir } from '../auth/accounts.js';
import {
  DEFAULT_VITE_CONFIG_TEMPLATE,
  getMiniprogramProjectPaths,
  isMiniprogramCustomApiEnabled,
} from './storage.js';
import { scheduleProjectCoverCapture } from './cover-capture.js';

export interface BuildOptions {
  /** Super admins may use custom deps/scripts; everyone else is pinned to the safe template. */
  isSuperAdmin?: boolean;
}

export interface MiniprogramBuildResult {
  ok: boolean;
  install_output: string;
  build_output: string;
  dist_index_path: string;
  install_skipped?: boolean;
  pool_used?: boolean;
  duration_ms?: number;
}

/**
 * Shared pre-warmed dependency pool covering standard MiniApp, MiniGame, and Dashboard templates.
 * Any project whose app/package.json dependencies are a subset of this pool (matching major version)
 * reuses the pre-warmed node_modules instantaneously with zero `npm install` latency.
 */
export const SHARED_POOL_DEPS: Record<string, string> = {
  vue: '^3.5.13',
  echarts: '^5.6.0',
  three: '^0.172.0',
  pptxgenjs: '^3.12.0',
  '@vitejs/plugin-vue': '^5.2.1',
  vite: '^6.0.0',
};

const DEPS_HASH_FILE = '.loomcraft-deps-hash';
const POOL_HASH_FILE = '.loomcraft-pool-hash';

let activePoolWarmPromise: Promise<string> | null = null;

export function getSharedBuildCacheRoot(): string {
  return path.join(resolveChatClawStateDir(), 'miniprogram', '_shared_build_cache');
}

function getSharedCachePaths() {
  const root = getSharedBuildCacheRoot();
  return {
    root,
    npmCacheDir: path.join(root, 'npm-cache'),
    npmHomeDir: path.join(root, 'npm-home'),
    poolDir: path.join(root, 'pool'),
    poolNodeModules: path.join(root, 'pool', 'node_modules'),
  };
}

interface ParsedPackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackageJson(pkgPath: string): ParsedPackageJson {
  const raw = fs.readFileSync(pkgPath, 'utf8');
  return JSON.parse(raw) as ParsedPackageJson;
}

export function extractAllDeps(pkg: ParsedPackageJson): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const src of [pkg.dependencies, pkg.devDependencies]) {
    if (!src || typeof src !== 'object') continue;
    for (const [k, v] of Object.entries(src)) {
      if (k && typeof v === 'string' && v.trim()) {
        merged[k] = v.trim();
      }
    }
  }
  return merged;
}

export function computeDepsHash(deps: Record<string, string>): string {
  const canonical = Object.keys(deps)
    .sort()
    .map((k) => `${k}@${deps[k]}`)
    .join('\n');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function parseMajorVersion(range: string): number | null {
  const m = range.trim().match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

export function isSatisfiedBySharedPool(deps: Record<string, string>): boolean {
  const entries = Object.entries(deps);
  if (entries.length === 0) return false;
  for (const [name, versionRange] of entries) {
    const poolRange = SHARED_POOL_DEPS[name];
    if (!poolRange) return false;
    // Allow matching major version (e.g. vite ^6.0.0 or ^5.4.10 -> only reuse when major matches)
    const reqMajor = parseMajorVersion(versionRange);
    const poolMajor = parseMajorVersion(poolRange);
    if (reqMajor !== null && poolMajor !== null && reqMajor !== poolMajor) {
      return false;
    }
  }
  return true;
}

function isSymlinkTo(linkPath: string, expectedTarget: string): boolean {
  try {
    const st = fs.lstatSync(linkPath);
    if (!st.isSymbolicLink()) return false;
    const resolved = path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
    return resolved === path.resolve(expectedTarget);
  } catch {
    return false;
  }
}

function isSymbolicLinkSafe(targetPath: string): boolean {
  try {
    return fs.lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

export async function warmSharedBuildPool(): Promise<string> {
  const cache = getSharedCachePaths();
  const desiredHash = computeDepsHash(SHARED_POOL_DEPS);
  const hashFile = path.join(cache.poolNodeModules, POOL_HASH_FILE);
  const viteBin = path.join(cache.poolNodeModules, '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');

  if (
    fs.existsSync(hashFile) &&
    fs.existsSync(viteBin) &&
    fs.readFileSync(hashFile, 'utf8').trim() === desiredHash
  ) {
    return cache.poolNodeModules;
  }

  if (activePoolWarmPromise) {
    return activePoolWarmPromise;
  }

  activePoolWarmPromise = (async () => {
    fs.mkdirSync(cache.npmCacheDir, { recursive: true });
    fs.mkdirSync(cache.npmHomeDir, { recursive: true });
    fs.mkdirSync(cache.poolDir, { recursive: true });

    const poolPkgPath = path.join(cache.poolDir, 'package.json');
    fs.writeFileSync(
      poolPkgPath,
      JSON.stringify(
        {
          name: 'loomcraft-shared-build-pool',
          private: true,
          version: '1.0.0',
          type: 'module',
          dependencies: SHARED_POOL_DEPS,
        },
        null,
        2,
      ),
      'utf8',
    );

    await runCommand(
      resolveNpmCommand(),
      ['install', '--prefer-offline', '--no-fund', '--no-audit', '--cache', cache.npmCacheDir],
      cache.poolDir,
      {
        npm_config_cache: cache.npmCacheDir,
        HOME: cache.npmHomeDir,
      },
    );

    fs.writeFileSync(hashFile, desiredHash, 'utf8');
    return cache.poolNodeModules;
  })().finally(() => {
    activePoolWarmPromise = null;
  });

  return activePoolWarmPromise;
}

interface EnsureDepsResult {
  skipped: boolean;
  poolUsed: boolean;
  output: string;
}

async function ensureDirDependencies(
  dir: string,
  pkgPath: string,
  allowPool: boolean,
): Promise<EnsureDepsResult> {
  const pkg = readPackageJson(pkgPath);
  const deps = extractAllDeps(pkg);
  if (Object.keys(deps).length === 0) {
    return {
      skipped: true,
      poolUsed: false,
      output: `[fast-build] skipped npm install in ${path.basename(dir)}/ (no dependencies)`,
    };
  }

  const cache = getSharedCachePaths();
  fs.mkdirSync(cache.npmCacheDir, { recursive: true });
  fs.mkdirSync(cache.npmHomeDir, { recursive: true });

  const depsHash = computeDepsHash(deps);
  const nodeModulesPath = path.join(dir, 'node_modules');
  const hashFile = path.join(nodeModulesPath, DEPS_HASH_FILE);

  // Fast Path 1: Reuse shared pre-warmed dependency pool via symlink (zero npm install!)
  if (allowPool && isSatisfiedBySharedPool(deps)) {
    try {
      const poolNodeModules = await warmSharedBuildPool();
      if (isSymlinkTo(nodeModulesPath, poolNodeModules)) {
        return {
          skipped: true,
          poolUsed: true,
          output: `[fast-build] reused shared dependency pool in ${path.basename(dir)}/`,
        };
      }
      if (!fs.existsSync(nodeModulesPath) && !isSymbolicLinkSafe(nodeModulesPath)) {
        fs.symlinkSync(poolNodeModules, nodeModulesPath, process.platform === 'win32' ? 'junction' : 'dir');
        return {
          skipped: true,
          poolUsed: true,
          output: `[fast-build] linked shared dependency pool into ${path.basename(dir)}/node_modules`,
        };
      }
      // If a real node_modules directory already exists and matches hash, reuse it without touching it
      if (
        !isSymbolicLinkSafe(nodeModulesPath) &&
        fs.existsSync(hashFile) &&
        fs.readFileSync(hashFile, 'utf8').trim() === depsHash
      ) {
        return {
          skipped: true,
          poolUsed: false,
          output: `[fast-build] skipped npm install in ${path.basename(dir)}/ (deps unchanged)`,
        };
      }
    } catch {
      // Fall back cleanly to local install if symlink/pool fails
    }
  }

  // If project previously linked to shared pool but now added custom packages, unlink ONLY the symlink
  if (isSymbolicLinkSafe(nodeModulesPath)) {
    fs.unlinkSync(nodeModulesPath);
  }

  // Fast Path 2: Skip npm install when package.json deps hash is unchanged and node_modules exists
  if (
    fs.existsSync(nodeModulesPath) &&
    fs.existsSync(hashFile) &&
    fs.readFileSync(hashFile, 'utf8').trim() === depsHash
  ) {
    return {
      skipped: true,
      poolUsed: false,
      output: `[fast-build] skipped npm install in ${path.basename(dir)}/ (deps unchanged)`,
    };
  }

  // Standard path: install with shared global npm cache & --prefer-offline
  const output = await runCommand(
    resolveNpmCommand(),
    ['install', '--prefer-offline', '--no-fund', '--no-audit', '--cache', cache.npmCacheDir],
    dir,
    {
      npm_config_cache: cache.npmCacheDir,
      HOME: cache.npmHomeDir,
    },
  );
  if (fs.existsSync(nodeModulesPath) && !isSymbolicLinkSafe(nodeModulesPath)) {
    fs.writeFileSync(hashFile, depsHash, 'utf8');
  }
  return {
    skipped: false,
    poolUsed: false,
    output,
  };
}

export async function buildMiniprogramProject(
  appId: string,
  options: BuildOptions = {},
): Promise<MiniprogramBuildResult> {
  const startedAt = Date.now();
  const paths = getMiniprogramProjectPaths(appId);
  const packageJsonPath = path.join(paths.appDir, 'package.json');
  const serverPackageJsonPath = path.join(paths.serverDir, 'package.json');
  const distIndexPath = path.join(paths.distDir, 'index.html');

  if (!fs.existsSync(packageJsonPath)) {
    throw new Error(`package.json not found: ${packageJsonPath}`);
  }

  const isSuperAdmin = options.isSuperAdmin === true;

  // Non-super-admins are pinned to the audited build template: shared dependency
  // pool only, standard `vite build` script, canonical vite.config.js.
  if (!isSuperAdmin) {
    enforceSafeBuildTemplate(paths.appDir, packageJsonPath);
  }

  const cache = getSharedCachePaths();
  fs.mkdirSync(cache.npmCacheDir, { recursive: true });
  fs.mkdirSync(cache.npmHomeDir, { recursive: true });

  // Prepare app/ and server/ dependencies in parallel
  const installTasks: Array<Promise<EnsureDepsResult>> = [
    ensureDirDependencies(paths.appDir, packageJsonPath, true),
  ];
  if (isMiniprogramCustomApiEnabled(appId) && fs.existsSync(serverPackageJsonPath)) {
    installTasks.push(ensureDirDependencies(paths.serverDir, serverPackageJsonPath, false));
  }
  const installResults = await Promise.all(installTasks);

  // Invoke local vite binary directly when build script is plain `vite build` (avoids ~400ms npm wrapper startup)
  const appPkg = readPackageJson(packageJsonPath);
  const buildScript = (appPkg.scripts?.build || '').trim();
  const localViteBin = path.join(
    paths.appDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'vite.cmd' : 'vite',
  );
  const useDirectVite = buildScript === 'vite build' && fs.existsSync(localViteBin);

  const buildOutput = useDirectVite
    ? await runCommand(localViteBin, ['build'], paths.appDir, {
        npm_config_cache: cache.npmCacheDir,
        HOME: cache.npmHomeDir,
      })
    : await runCommand(resolveNpmCommand(), ['run', 'build'], paths.appDir, {
        npm_config_cache: cache.npmCacheDir,
        HOME: cache.npmHomeDir,
      });

  if (!fs.existsSync(distIndexPath)) {
    throw new Error(`Build completed but dist/index.html is missing: ${distIndexPath}`);
  }

  // Fire-and-forget real page thumbnail capture after build succeeds
  scheduleProjectCoverCapture(appId, { force: true, reason: 'build' });

  return {
    ok: true,
    install_output: installResults.map((r) => r.output).filter(Boolean).join('\n'),
    build_output: buildOutput,
    dist_index_path: distIndexPath,
    install_skipped: installResults.every((r) => r.skipped),
    pool_used: installResults.some((r) => r.poolUsed),
    duration_ms: Date.now() - startedAt,
  };
}

function resolveNpmCommand(): string {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

/** Lifecycle hooks execute arbitrary code at install time — never allowed for non-admins. */
const FORBIDDEN_LIFECYCLE_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish'];

/**
 * Pin a non-super-admin project to the audited build template (doc 04 §4.2):
 * shared-pool-only dependencies, a plain `vite build` script, and the canonical
 * `vite.config.js` — otherwise a generated config or postinstall hook could run
 * arbitrary code during the build.
 */
export function enforceSafeBuildTemplate(appDir: string, packageJsonPath: string): void {
  const pkg = readPackageJson(packageJsonPath);
  const deps = extractAllDeps(pkg);
  if (!isSatisfiedBySharedPool(deps)) {
    const outside = Object.keys(deps).filter((name) => !SHARED_POOL_DEPS[name]);
    throw new Error(
      outside.length > 0
        ? `非管理员项目仅允许使用共享依赖池中的依赖，不支持：${outside.join(', ')}；如需新增前端依赖请联系管理员审核放行。`
        : '非管理员项目的依赖版本主号必须与共享依赖池一致。',
    );
  }
  for (const name of FORBIDDEN_LIFECYCLE_SCRIPTS) {
    if (pkg.scripts && typeof pkg.scripts[name] === 'string') {
      throw new Error(`非管理员项目禁止使用 ${name} 构建钩子。`);
    }
  }
  const buildScript = String(pkg.scripts?.build || '').trim();
  if (buildScript !== 'vite build') {
    throw new Error(`非管理员项目的构建脚本必须为 "vite build"，当前为 "${buildScript || '(空)'}"。`);
  }
  const altViteConfigs = ['vite.config.ts', 'vite.config.mjs', 'vite.config.cjs', 'vite.config.mts', 'vite.config.cts'];
  for (const cfgName of altViteConfigs) {
    const altPath = path.join(appDir, cfgName);
    if (fs.existsSync(altPath)) {
      throw new Error(`非管理员项目禁止使用自定义构建配置 ${cfgName}，请统一使用平台默认 vite.config.js。`);
    }
  }
  const viteConfigPath = path.join(appDir, 'vite.config.js');
  const existing = fs.existsSync(viteConfigPath) ? fs.readFileSync(viteConfigPath, 'utf8') : '';
  if (existing.trim() !== DEFAULT_VITE_CONFIG_TEMPLATE.trim()) {
    fs.writeFileSync(viteConfigPath, DEFAULT_VITE_CONFIG_TEMPLATE, 'utf8');
  }
}

/** Whitelist-only build environment: host secrets never reach npm/vite subprocesses. */
export function buildCommandEnv(extraEnv: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: extraEnv.HOME || path.join(os.tmpdir(), 'loomcraft-build-home'),
    NODE_ENV: 'development',
  };
  const cache = extraEnv.npm_config_cache || extraEnv.NPM_CONFIG_CACHE;
  if (cache) {
    env.npm_config_cache = cache;
    env.NPM_CONFIG_CACHE = cache;
  }
  return env;
}

async function runCommand(
  command: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: buildCommandEnv(extraEnv),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.on('error', (error) => {
      reject(error);
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve(trimOutput(output));
      } else {
        reject(
          new Error(
            trimOutput(output) ||
              `${command} ${args.join(' ')} exited with code ${code}`,
          ),
        );
      }
    });
  });
}

function trimOutput(output: string): string {
  const lines = output.trim().split('\n');
  return lines.slice(-120).join('\n');
}
