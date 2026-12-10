import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildProjectCoverUrl,
  captureProjectCover,
  getProjectCoverFilePath,
  resolveProjectCoverMeta,
} from './cover-capture.js';

describe('project cover auto-capture', () => {
  it('resolves cover metadata only when a valid cover.jpg exists on disk', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-cover-meta-'));
    try {
      const fakeProject = { appId: 'mp_test123', rootDir: tmpRoot };
      expect(resolveProjectCoverMeta(fakeProject)).toBeNull();

      const coverPath = getProjectCoverFilePath(fakeProject);
      fs.mkdirSync(path.dirname(coverPath), { recursive: true });
      fs.writeFileSync(coverPath, Buffer.alloc(1024, 0xaa));

      const meta = resolveProjectCoverMeta(fakeProject);
      expect(meta).not.toBeNull();
      expect(meta!.filePath).toBe(coverPath);
      expect(meta!.size).toBe(1024);
      expect(meta!.url).toBe(buildProjectCoverUrl('mp_test123', meta!.mtimeMs));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('captures a real JPEG thumbnail from built dist/index.html via headless Chrome', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'loomcraft-cover-real-'));
    const distDir = path.join(tmpRoot, 'app', 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      `<!doctype html><html><body style="margin:0;background:linear-gradient(135deg,#0f172a,#312e81);color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;"><h1>LoomCraft Cover Test</h1></body></html>`,
      'utf8',
    );

    try {
      const project: any = {
        appId: 'mp_capture_test',
        accountId: '',
        kind: 'miniapp',
        name: 'Cover Test',
        rootDir: tmpRoot,
        distDir,
        publishStatus: 'unpublished',
        publishedVersion: 0,
      };
      const result = await captureProjectCover(project, { gatewayPort: null });
      expect(result).not.toBeNull();
      expect(fs.existsSync(result!.filePath)).toBe(true);
      const buf = fs.readFileSync(result!.filePath);
      // JPEG magic bytes FF D8 FF
      expect(buf[0]).toBe(0xff);
      expect(buf[1]).toBe(0xd8);
      expect(buf[2]).toBe(0xff);
      expect(buf.length).toBeGreaterThan(1024);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 25_000);
});
