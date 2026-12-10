import http from 'node:http';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import * as filesDB from '../db/files.js';
import * as platformDB from '../db/platform.js';
import * as fileStorage from '../media/fileStorage.js';
import { logger } from '../util/logger.js';

export interface FileShareRequestContext {
  accountId: string;
  username: string;
}

export interface FileShareParsedUrl {
  pathname: string;
  searchParams: URLSearchParams;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendOk(res: http.ServerResponse, data: unknown, status = 200): void {
  sendJson(res, status, { code: 0, data });
}

function sendErr(res: http.ServerResponse, status: number, error: string): void {
  sendJson(res, status, { code: status, error });
}

function sendHtml(
  res: http.ServerResponse,
  status: number,
  html: string,
  extraHeaders?: Record<string, string>,
): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...(extraHeaders || {}) });
  res.end(html);
}

function parseCookies(req: http.IncomingMessage): Record<string, string> {
  const raw = String(req.headers.cookie || '');
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function filePassCookieName(shareCode: string): string {
  const safe = String(shareCode || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return `loomcraft_file_pass_${safe}`;
}

function verifyPasscodeHashCookie(req: http.IncomingMessage, shareCode: string, expectedHash: string): boolean {
  if (!expectedHash) return false;
  const cookies = parseCookies(req);
  const candidate = cookies[filePassCookieName(shareCode)] || '';
  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf-8');
  const b = Buffer.from(expectedHash, 'utf-8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function parseBody<T = Record<string, any>>(req: http.IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString();
      if (raw.length > 2 * 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(raw) as T);
      } catch {
        // Also support application/x-www-form-urlencoded from passcode HTML form
        const params = new URLSearchParams(raw);
        const obj: Record<string, string> = {};
        params.forEach((v, k) => {
          obj[k] = v;
        });
        resolve(obj as unknown as T);
      }
    });
    req.on('error', reject);
  });
}

function hashPasscode(passcode: string): string {
  return createHash('sha256').update(`loomcraft_file_share:${passcode.trim()}`).digest('hex');
}

function verifyPasscode(passcode: string, expectedHash: string): boolean {
  if (!expectedHash) return false;
  const candidate = hashPasscode(passcode || '');
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function classifyFileCategory(fileName: string, contentType: string): 'word' | 'doc' | 'media' | 'other' {
  const lower = (fileName || '').toLowerCase();
  const mime = (contentType || '').toLowerCase();
  if (lower.endsWith('.docx') || lower.endsWith('.doc') || mime.includes('wordprocessingml')) {
    return 'word';
  }
  if (
    lower.endsWith('.pdf') ||
    lower.endsWith('.md') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.pptx') ||
    lower.endsWith('.csv')
  ) {
    return 'doc';
  }
  if (
    mime.startsWith('image/') ||
    mime.startsWith('audio/') ||
    mime.startsWith('video/') ||
    /\.(png|jpe?g|gif|webp|mp3|wav|mp4|mov)$/.test(lower)
  ) {
    return 'media';
  }
  return 'other';
}

export async function handleManagedFilesList(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  parsedUrl: FileShareParsedUrl,
  ctx: FileShareRequestContext,
): Promise<void> {
  try {
    const category = (parsedUrl.searchParams.get('category') || 'all').trim(); // word | doc | media | all
    const keyword = (parsedUrl.searchParams.get('keyword') || '').trim().toLowerCase();
    const rawPage = Number(parsedUrl.searchParams.get('page') || 1);
    const rawPageSize = Number(
      parsedUrl.searchParams.get('page_size') || parsedUrl.searchParams.get('pageSize') || 20,
    );
    const requestedPage = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
    const pageSize =
      Number.isFinite(rawPageSize) && rawPageSize >= 1 ? Math.min(200, Math.floor(rawPageSize)) : 20;

    const [filesRes, shares] = await Promise.all([
      filesDB.queryFiles({ accountId: ctx.accountId, page: 1, pageSize: 1000 }),
      platformDB.listFileSharesByAccount(ctx.accountId),
    ]);

    const shareMap = new Map(shares.map((s) => [s.fileId, s]));

    const allItems = filesRes.data.map((f) => {
      const share = shareMap.get(f.fileId) || null;
      const fileCategory = classifyFileCategory(f.fileName, f.contentType);
      const ext = path.extname(f.fileName || '').replace(/^\./, '').toUpperCase() || 'FILE';
      const visibility: platformDB.FileShareVisibility = share?.visibility || 'private';
      const shareUrl = share && visibility !== 'private' ? `/share/file/${share.shareCode}` : '';
      const directDownloadUrl =
        share && visibility === 'public' ? `/share/file/${share.shareCode}/download` : '';

      return {
        id: f.id,
        fileId: f.fileId,
        fileName: f.fileName,
        fileUrl: f.fileUrl,
        fileSize: f.fileSize,
        contentType: f.contentType,
        agentId: f.agentId || '',
        createdAt: f.createdAt,
        category: fileCategory,
        isWord: fileCategory === 'word',
        ext,
        share: {
          shareCode: share?.shareCode || '',
          visibility,
          hasPasscode: Boolean(share?.passcodeHash),
          downloadCount: share?.downloadCount || 0,
          shareUrl,
          directDownloadUrl,
        },
      };
    });

    const stats = {
      total: allItems.length,
      wordCount: allItems.filter((i) => i.isWord).length,
      sharedCount: allItems.filter((i) => i.share.visibility !== 'private').length,
      totalBytes: allItems.reduce((acc, i) => acc + (i.fileSize || 0), 0),
    };

    const filtered = allItems.filter((item) => {
      if (category === 'word' && !item.isWord) return false;
      if (category === 'doc' && item.category !== 'doc' && !item.isWord) return false;
      if (category === 'media' && item.category !== 'media') return false;
      if (keyword) {
        const hay = `${item.fileName} ${item.agentId} ${item.ext}`.toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const start = (page - 1) * pageSize;
    const pagedItems = filtered.slice(start, start + pageSize);

    sendOk(res, {
      items: pagedItems,
      stats,
      total,
      page,
      pageSize,
      totalPages,
    });
  } catch (err) {
    logger.error(`handleManagedFilesList failed: ${err}`);
    sendErr(res, 500, `读取云文件库失败: ${err}`);
  }
}

export async function handleFileShareUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: FileShareParsedUrl,
  ctx: FileShareRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/api\/files\/([^/]+)\/share$/);
    const fileId = match ? decodeURIComponent(match[1]) : '';
    if (!fileId) {
      sendErr(res, 400, '缺少 fileId');
      return;
    }

    const fileRecord = await filesDB.getFileRecordByFileId(fileId);
    if (!fileRecord) {
      sendErr(res, 404, '文件不存在');
      return;
    }
    if (fileRecord.accountId !== ctx.accountId) {
      sendErr(res, 403, '无权操作该文件');
      return;
    }

    const body = await parseBody<{ visibility?: string; passcode?: string }>(req);
    const visRaw = String(body.visibility || 'private').trim();
    const visibility: platformDB.FileShareVisibility =
      visRaw === 'public' || visRaw === 'passcode' ? visRaw : 'private';

    const existing = await platformDB.getFileShareByFileId(fileId);
    let passcodeHash = existing?.passcodeHash || '';
    if (visibility === 'passcode') {
      const rawPass = String(body.passcode || '').trim();
      if (rawPass) {
        if (rawPass.length < 4 || rawPass.length > 32) {
          sendErr(res, 400, '分享口令长度需在 4-32 位之间');
          return;
        }
        passcodeHash = hashPasscode(rawPass);
      } else if (!passcodeHash) {
        sendErr(res, 400, '首次开启口令分享时请设置 4-32 位访问口令');
        return;
      }
    }

    const share = await platformDB.upsertFileShare({
      fileId,
      accountId: ctx.accountId,
      visibility,
      passcodeHash,
    });

    await platformDB.appendAuditLog({
      accountId: ctx.accountId,
      username: ctx.username,
      action: 'file.share_update',
      targetType: 'file',
      targetId: fileId,
      detail: {
        fileName: fileRecord.fileName,
        visibility: share.visibility,
        shareCode: share.shareCode,
      },
    });

    sendOk(res, {
      share: {
        shareCode: share.shareCode,
        visibility: share.visibility,
        hasPasscode: Boolean(share.passcodeHash),
        downloadCount: share.downloadCount,
        shareUrl: share.visibility !== 'private' ? `/share/file/${share.shareCode}` : '',
        directDownloadUrl: share.visibility === 'public' ? `/share/file/${share.shareCode}/download` : '',
      },
    });
  } catch (err) {
    logger.error(`handleFileShareUpdate failed: ${err}`);
    sendErr(res, 500, `更新文件分享配置失败: ${err}`);
  }
}

function detectSharePreviewKind(
  fileName?: string,
  contentType?: string,
): 'docx' | 'pdf' | 'image' | 'video' | 'audio' | 'none' {
  const lower = String(fileName || '').toLowerCase();
  const mime = String(contentType || '').toLowerCase();
  if (lower.endsWith('.docx') || mime.includes('wordprocessingml.document')) {
    return 'docx';
  }
  if (lower.endsWith('.pdf') || mime === 'application/pdf') {
    return 'pdf';
  }
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/.test(lower)) {
    return 'image';
  }
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv)$/.test(lower)) {
    return 'video';
  }
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac)$/.test(lower)) {
    return 'audio';
  }
  return 'none';
}

function defaultShareStatusTitle(fileName?: string, contentType?: string): string {
  const kind = detectSharePreviewKind(fileName, contentType);
  if (kind === 'video') return '视频在线播放与下载';
  if (kind === 'audio') return '音频在线播放与下载';
  if (kind === 'image') return '图片在线预览与下载';
  if (kind === 'pdf') return 'PDF 在线预览与下载';
  if (kind === 'docx') return 'Word 在线预览与下载';
  return '文件分享与下载';
}

function renderSharePage(params: {
  statusTitle: string;
  fileName?: string;
  fileSizeText?: string;
  ext?: string;
  contentType?: string;
  downloadCount?: number;
  ownerName?: string;
  shareCode?: string;
  mode: 'public' | 'passcode' | 'blocked';
  errorMessage?: string;
}): string {
  const safeFileName = escapeHtml(params.fileName || '织机智造文档');
  const safeExt = escapeHtml(params.ext || 'DOCX');
  const safeSize = escapeHtml(params.fileSizeText || '');
  const safeOwner = escapeHtml(params.ownerName || '织机智造创作者');
  const safeErr = escapeHtml(params.errorMessage || '');
  const code = encodeURIComponent(params.shareCode || '');
  const previewKind =
    params.mode === 'public' ? detectSharePreviewKind(params.fileName, params.contentType) : 'none';

  if (params.mode === 'public' && previewKind !== 'none') {
    const inlineUrl = `/share/file/${code}/download?inline=1`;
    const downloadUrl = `/share/file/${code}/download`;
    const isDocx = previewKind === 'docx';

    const stageHtml = isDocx
      ? `<div id="docxLoading" class="viewer-state">
           <div class="spinner"></div>
           <div class="state-title">正在解析 Word 文档排版...</div>
           <div class="state-sub">使用本地开源 docx-preview 引擎实时渲染，无需下载即可查阅全文</div>
         </div>
         <div id="docxError" class="viewer-state" style="display: none;">
           <div class="state-title" style="color: #fda4af;">在线预览渲染失败</div>
           <div id="docxErrorMsg" class="state-sub">当前文档可能包含特殊兼容格式，请直接下载原件查看。</div>
           <a class="btn-primary" style="margin-top: 14px;" href="${downloadUrl}">
             <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
             <span>下载 ${safeExt} 原件</span>
           </a>
         </div>
         <div id="docxViewport" class="docx-viewport">
           <div id="docxStage" class="docx-stage"></div>
         </div>`
      : previewKind === 'pdf'
        ? `<iframe class="pdf-frame" src="${inlineUrl}" title="${safeFileName}"></iframe>`
        : previewKind === 'video'
          ? `<div class="media-viewer">
               <div class="video-shell">
                 <video class="video-player" controls playsinline webkit-playsinline preload="metadata" src="${inlineUrl}">
                   您的浏览器暂不支持内嵌视频播放，请点击右上角下载原件。
                 </video>
               </div>
               <div class="media-tip">支持直接在线播放、全屏观看与进度拖拽，也可点击右上角下载 ${safeExt} 原件保存至本地</div>
             </div>`
          : previewKind === 'audio'
            ? `<div class="media-viewer">
                 <div class="audio-card">
                   <div class="audio-ico">
                     <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>
                   </div>
                   <div class="audio-title">${safeFileName}</div>
                   <audio class="audio-player" controls preload="metadata" src="${inlineUrl}"></audio>
                 </div>
               </div>`
            : `<div class="img-viewer"><img src="${inlineUrl}" alt="${safeFileName}" /></div>`;

    const badgeIconSvg =
      previewKind === 'video'
        ? `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`
        : previewKind === 'audio'
          ? `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>`
          : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`;

    const zoomToolbar = isDocx
      ? `<div class="zoom-group" aria-label="缩放控制">
           <button type="button" class="tool-btn" id="zoomOutBtn" title="缩小">-</button>
           <span class="zoom-val" id="zoomVal">100%</span>
           <button type="button" class="tool-btn" id="zoomInBtn" title="放大">+</button>
           <button type="button" class="tool-btn" id="zoomResetBtn" title="重置缩放">1:1</button>
         </div>`
      : '';

    const docxScripts = isDocx
      ? `<script src="/web/vendor/jszip.min.js"></script>
         <script src="/web/vendor/docx-preview.min.js"></script>
         <script>
           (function () {
             var inlineUrl = ${JSON.stringify(inlineUrl)};
             var loadingEl = document.getElementById('docxLoading');
             var errorEl = document.getElementById('docxError');
             var errorMsgEl = document.getElementById('docxErrorMsg');
             var stageEl = document.getElementById('docxStage');
             var zoomValEl = document.getElementById('zoomVal');
             var zoom = 1;

             function applyZoom() {
               if (!stageEl) return;
               stageEl.style.transform = 'scale(' + zoom + ')';
               stageEl.style.transformOrigin = 'top center';
               if (zoomValEl) zoomValEl.textContent = Math.round(zoom * 100) + '%';
             }

             var zOut = document.getElementById('zoomOutBtn');
             var zIn = document.getElementById('zoomInBtn');
             var zReset = document.getElementById('zoomResetBtn');
             if (zOut) zOut.addEventListener('click', function () { zoom = Math.max(0.5, +(zoom - 0.1).toFixed(2)); applyZoom(); });
             if (zIn) zIn.addEventListener('click', function () { zoom = Math.min(1.6, +(zoom + 0.1).toFixed(2)); applyZoom(); });
             if (zReset) zReset.addEventListener('click', function () { zoom = 1; applyZoom(); });

             function showError(msg) {
               if (loadingEl) loadingEl.style.display = 'none';
               if (errorEl) errorEl.style.display = 'flex';
               if (errorMsgEl && msg) errorMsgEl.textContent = msg;
             }

             if (!window.docx || typeof window.docx.renderAsync !== 'function') {
               showError('Word 预览引擎加载失败，请刷新页面或直接下载原件。');
               return;
             }

             fetch(inlineUrl, { credentials: 'same-origin' })
               .then(function (resp) {
                 if (!resp.ok) throw new Error('文档拉取失败 (HTTP ' + resp.status + ')');
                 return resp.arrayBuffer();
               })
               .then(function (buffer) {
                 return window.docx.renderAsync(buffer, stageEl, null, {
                   className: 'loom-docx',
                   inWrapper: true,
                   ignoreWidth: false,
                   ignoreHeight: false,
                   ignoreFonts: false,
                   breakPages: true,
                   ignoreLastRenderedPageBreak: true,
                   experimental: false,
                   trimXmlDeclaration: true,
                   useBase64URL: true,
                   renderHeaders: true,
                   renderFooters: true,
                   renderFootnotes: true,
                   renderEndnotes: true,
                 });
               })
               .then(function () {
                 if (loadingEl) loadingEl.style.display = 'none';
                 if (window.innerWidth < 860) {
                   var fit = Math.max(0.42, Math.min(1, (window.innerWidth - 28) / 820));
                   zoom = +fit.toFixed(2);
                   applyZoom();
                 }
               })
               .catch(function (err) {
                 showError((err && err.message) ? err.message : '无法解析该 Word 文档，请直接下载查看。');
               });
           })();
         </script>`
      : '';

    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeFileName} · 织机智造在线预览</title>
  <style>
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: #0b1120;
      color: #f8fafc;
      display: flex;
      flex-direction: column;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px 16px;
      flex-wrap: wrap;
      padding: 12px 20px;
      background: rgba(15, 23, 42, 0.94);
      border-bottom: 1px solid rgba(148, 163, 184, 0.18);
      backdrop-filter: blur(14px);
    }
    .top-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
      flex: 1 1 320px;
    }
    .doc-badge-ico {
      width: 38px;
      height: 38px;
      flex-shrink: 0;
      border-radius: 11px;
      background: linear-gradient(135deg, #6366f1, #06b6d4);
      display: grid;
      place-items: center;
      color: #fff;
      box-shadow: 0 8px 20px rgba(99, 102, 241, 0.32);
    }
    .title-wrap { min-width: 0; flex: 1; }
    .doc-title {
      margin: 0;
      font-size: 15px;
      font-weight: 700;
      color: #f8fafc;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .meta-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 5px;
      font-size: 11.5px;
      color: #94a3b8;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      white-space: nowrap;
      flex-shrink: 0;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(30, 41, 59, 0.85);
      border: 1px solid rgba(148, 163, 184, 0.22);
      color: #cbd5e1;
      font-size: 11px;
      line-height: 1.4;
    }
    .pill-brand {
      background: rgba(99, 102, 241, 0.18);
      border-color: rgba(129, 140, 248, 0.36);
      color: #a5b4fc;
      font-weight: 600;
    }
    .top-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: nowrap;
      flex-shrink: 0;
    }
    .zoom-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 3px;
      border-radius: 10px;
      background: rgba(30, 41, 59, 0.85);
      border: 1px solid rgba(148, 163, 184, 0.2);
      flex-shrink: 0;
    }
    .tool-btn {
      min-width: 28px;
      height: 28px;
      padding: 0 7px;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: #e2e8f0;
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .tool-btn:hover { background: rgba(148, 163, 184, 0.2); }
    .zoom-val {
      min-width: 42px;
      text-align: center;
      font-size: 12px;
      font-weight: 600;
      color: #cbd5e1;
    }
    .btn-primary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 8px 14px;
      border-radius: 10px;
      border: none;
      background: linear-gradient(135deg, #6366f1 0%, #3b82f6 52%, #06b6d4 100%);
      color: #ffffff;
      font-size: 13px;
      font-weight: 700;
      text-decoration: none;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
      box-shadow: 0 8px 22px rgba(99, 102, 241, 0.32);
    }
    .btn-primary:hover { filter: brightness(1.06); }
    .viewer-main {
      flex: 1;
      overflow: auto;
      background: radial-gradient(720px 360px at 15% 0%, rgba(99,102,241,.14), transparent 60%),
                  radial-gradient(640px 360px at 85% 100%, rgba(6,182,212,.1), transparent 60%),
                  #0f172a;
      display: flex;
      flex-direction: column;
    }
    .viewer-state {
      margin: auto;
      padding: 48px 24px;
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 10px;
    }
    .spinner {
      width: 34px;
      height: 34px;
      border-radius: 50%;
      border: 3px solid rgba(148, 163, 184, 0.25);
      border-top-color: #38bdf8;
      animation: spin 0.85s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .state-title { font-size: 15px; font-weight: 700; color: #f1f5f9; }
    .state-sub { font-size: 12.5px; color: #94a3b8; max-width: 420px; line-height: 1.6; }
    .docx-viewport {
      width: 100%;
      padding: 20px 14px 48px;
      display: flex;
      justify-content: center;
    }
    .docx-stage {
      width: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      transition: transform 0.14s ease;
    }
    .docx-stage .loom-docx-wrapper {
      background: transparent !important;
      padding: 0 !important;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 20px;
    }
    .docx-stage section.loom-docx {
      box-shadow: 0 18px 48px rgba(2, 6, 23, 0.55) !important;
      border-radius: 6px;
      margin-bottom: 0 !important;
      color: #111827;
    }
    .pdf-frame {
      width: 100%;
      flex: 1;
      min-height: calc(100vh - 68px);
      border: none;
      background: #1e293b;
    }
    .img-viewer {
      margin: auto;
      padding: 24px;
      max-width: 100%;
    }
    .img-viewer img {
      max-width: 100%;
      max-height: calc(100vh - 120px);
      border-radius: 12px;
      box-shadow: 0 20px 48px rgba(0, 0, 0, 0.45);
    }
    .media-viewer {
      margin: auto;
      width: 100%;
      max-width: 1180px;
      padding: 24px 20px 32px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
    }
    .video-shell {
      width: 100%;
      display: flex;
      justify-content: center;
      align-items: center;
      border-radius: 16px;
      overflow: hidden;
      background: #020617;
      border: 1px solid rgba(56, 189, 248, 0.28);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.58);
    }
    .video-player {
      display: block;
      width: 100%;
      max-height: calc(100vh - 170px);
      background: #000;
      outline: none;
    }
    .media-tip {
      font-size: 12.5px;
      color: #94a3b8;
      text-align: center;
    }
    .audio-card {
      width: 100%;
      max-width: 520px;
      padding: 32px 26px;
      border-radius: 18px;
      background: rgba(15, 23, 42, 0.86);
      border: 1px solid rgba(56, 189, 248, 0.3);
      box-shadow: 0 24px 60px rgba(2, 6, 23, 0.55);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 16px;
      text-align: center;
    }
    .audio-ico {
      width: 68px;
      height: 68px;
      border-radius: 18px;
      background: linear-gradient(135deg, #6366f1, #06b6d4);
      display: grid;
      place-items: center;
      color: #fff;
      box-shadow: 0 12px 28px rgba(99, 102, 241, 0.35);
    }
    .audio-title {
      font-size: 16px;
      font-weight: 700;
      color: #f8fafc;
      word-break: break-word;
    }
    .audio-player {
      width: 100%;
    }
    @media (max-width: 720px) {
      .topbar {
        flex-direction: column;
        align-items: stretch;
        gap: 10px;
        padding: 10px 12px;
      }
      .top-left {
        flex: none;
        width: 100%;
        gap: 10px;
      }
      .doc-badge-ico {
        width: 34px;
        height: 34px;
        border-radius: 9px;
      }
      .doc-title {
        font-size: 14px;
        line-height: 1.3;
      }
      .meta-row {
        flex-wrap: nowrap;
        overflow-x: auto;
        scrollbar-width: none;
        -webkit-overflow-scrolling: touch;
        gap: 5px;
        margin-top: 4px;
        padding-bottom: 1px;
      }
      .meta-row::-webkit-scrollbar { display: none; }
      .pill {
        font-size: 10.5px;
        padding: 2px 7px;
      }
      .pill-brand { display: none; }
      .top-actions {
        width: 100%;
        justify-content: space-between;
        padding-top: 8px;
        border-top: 1px solid rgba(148, 163, 184, 0.14);
        gap: 8px;
      }
      .zoom-group { padding: 2px; }
      .tool-btn { min-width: 26px; height: 26px; padding: 0 6px; font-size: 12px; }
      .zoom-val { min-width: 38px; font-size: 11.5px; }
      .btn-primary {
        padding: 7px 12px;
        font-size: 12.5px;
      }
      .docx-viewport { padding: 12px 6px 32px; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="top-left">
      <div class="doc-badge-ico">
        ${badgeIconSvg}
      </div>
      <div class="title-wrap">
        <h1 class="doc-title" title="${safeFileName}">${safeFileName}</h1>
        <div class="meta-row">
          <span class="pill pill-brand">织机智造 · ${escapeHtml(params.statusTitle)}</span>
          <span class="pill">${safeExt}</span>
          ${safeSize ? `<span class="pill">${safeSize}</span>` : ''}
          <span class="pill">归属：${safeOwner}</span>
          <span class="pill">已下载 ${params.downloadCount ?? 0} 次</span>
        </div>
      </div>
    </div>
    <div class="top-actions">
      ${zoomToolbar}
      <a class="btn-primary" href="${downloadUrl}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        <span>下载 ${safeExt} 原件</span>
      </a>
    </div>
  </header>
  <main class="viewer-main">
    ${stageHtml}
  </main>
  ${docxScripts}
</body>
</html>`;
  }

  const actionBlock =
    params.mode === 'public'
      ? `<div class="preview-note">当前格式（${safeExt}）暂不支持浏览器内排版预览，请直接下载到本地查看。</div>
         <a class="btn-primary" href="/share/file/${code}/download">
           <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
           <span>立即下载 ${safeExt} 文档</span>
         </a>`
      : params.mode === 'passcode'
        ? `<form method="POST" action="/share/file/${code}" class="pass-form">
             ${safeErr ? `<div class="err-msg">${safeErr}</div>` : ''}
             <input type="password" name="passcode" class="pass-input" placeholder="请输入文件访问口令" required autocomplete="off" />
             <button type="submit" class="btn-primary">
               <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
               <span>验证口令并在线预览 / 下载</span>
             </button>
           </form>`
        : `<div class="blocked-tip">${escapeHtml(params.errorMessage || '该分享链接已关闭或文件不存在，请联系文档归属者重新开启分享。')}</div>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeFileName} · 织机智造云文件交付中心</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: radial-gradient(720px 420px at 10% 0%, rgba(99,102,241,.28), transparent 60%),
                  radial-gradient(640px 420px at 90% 100%, rgba(6,182,212,.22), transparent 60%),
                  #060913;
      color: #f8fafc;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      width: 100%;
      max-width: 460px;
      padding: 32px 28px;
      border-radius: 22px;
      background: rgba(15, 23, 42, 0.86);
      border: 1px solid rgba(129, 140, 248, 0.34);
      box-shadow: 0 28px 72px rgba(2, 6, 23, 0.65);
      backdrop-filter: blur(18px);
      text-align: center;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(99, 102, 241, 0.16);
      border: 1px solid rgba(99, 102, 241, 0.35);
      color: #a5b4fc;
      font-size: 12px;
      font-weight: 700;
      margin-bottom: 20px;
    }
    .file-ico {
      width: 72px;
      height: 72px;
      margin: 0 auto 18px;
      border-radius: 20px;
      background: linear-gradient(135deg, #6366f1, #06b6d4);
      display: grid;
      place-items: center;
      color: #ffffff;
      box-shadow: 0 14px 32px rgba(99, 102, 241, 0.36);
    }
    h1 { margin: 0 0 10px; font-size: 20px; line-height: 1.4; word-break: break-word; }
    .meta {
      display: flex;
      justify-content: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 20px;
    }
    .pill {
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(30, 41, 59, 0.8);
      border: 1px solid rgba(148, 163, 184, 0.2);
      color: #cbd5e1;
      font-size: 12px;
    }
    .preview-note {
      margin-bottom: 14px;
      padding: 10px 12px;
      border-radius: 10px;
      background: rgba(30, 41, 59, 0.68);
      border: 1px solid rgba(148, 163, 184, 0.2);
      color: #94a3b8;
      font-size: 12.5px;
      line-height: 1.5;
    }
    .btn-primary {
      width: 100%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 13px 20px;
      border-radius: 12px;
      border: none;
      background: linear-gradient(135deg, #6366f1 0%, #3b82f6 52%, #06b6d4 100%);
      color: #ffffff;
      font-size: 15px;
      font-weight: 700;
      text-decoration: none;
      cursor: pointer;
      box-shadow: 0 12px 28px rgba(99, 102, 241, 0.35);
    }
    .pass-form { display: flex; flex-direction: column; gap: 12px; }
    .pass-input {
      width: 100%;
      padding: 12px 14px;
      border-radius: 11px;
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: rgba(30, 41, 59, 0.72);
      color: #f8fafc;
      font-size: 14px;
      outline: none;
    }
    .err-msg {
      padding: 9px 12px;
      border-radius: 10px;
      background: rgba(244, 63, 94, 0.16);
      border: 1px solid rgba(244, 63, 94, 0.4);
      color: #fda4af;
      font-size: 13px;
    }
    .blocked-tip {
      padding: 14px;
      border-radius: 12px;
      background: rgba(30, 41, 59, 0.7);
      color: #cbd5e1;
      font-size: 13.5px;
      line-height: 1.6;
    }
    .foot { margin-top: 22px; font-size: 11.5px; color: #64748b; }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">织机智造 · ${escapeHtml(params.statusTitle)}</div>
    <div class="file-ico">
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/>
        <polyline points="14 2 14 8 20 8"/>
        <line x1="16" y1="13" x2="8" y2="13"/>
        <line x1="16" y1="17" x2="8" y2="17"/>
      </svg>
    </div>
    <h1>${safeFileName}</h1>
    ${
      params.mode !== 'blocked'
        ? `<div class="meta">
             <span class="pill">${safeExt}</span>
             ${safeSize ? `<span class="pill">${safeSize}</span>` : ''}
             <span class="pill">归属：${safeOwner}</span>
             <span class="pill">已下载 ${params.downloadCount ?? 0} 次</span>
           </div>`
        : ''
    }
    ${actionBlock}
    <div class="foot">LoomCraft AI · 织机智造智能体创作平台</div>
  </div>
</body>
</html>`;
}

export async function handlePublicFileSharePage(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: FileShareParsedUrl,
): Promise<void> {
  const match = parsedUrl.pathname.match(/^\/share\/file\/([^/]+)$/);
  const shareCode = match ? decodeURIComponent(match[1]) : '';
  if (!shareCode) {
    sendHtml(res, 404, renderSharePage({ statusTitle: '链接无效', mode: 'blocked', errorMessage: '分享链接无效' }));
    return;
  }

  const share = await platformDB.getFileShareByCode(shareCode);
  if (!share || share.visibility === 'private') {
    sendHtml(
      res,
      403,
      renderSharePage({
        statusTitle: '分享已关闭',
        fileName: '该文档暂未开启公开分享',
        mode: 'blocked',
        errorMessage: '该文件处于私有状态或已取消分享，请联系文档创建者重新开启。',
      }),
    );
    return;
  }

  const fileRecord = await filesDB.getFileRecordByFileId(share.fileId);
  if (!fileRecord) {
    sendHtml(res, 404, renderSharePage({ statusTitle: '文件已移除', mode: 'blocked', errorMessage: '原文件已从云文件库删除。' }));
    return;
  }

  const owner = await platformDB.getUserProfile(share.accountId);
  const ext = path.extname(fileRecord.fileName || '').replace(/^\./, '').toUpperCase() || 'DOCX';
  const baseParams = {
    fileName: fileRecord.fileName,
    fileSizeText: formatBytes(fileRecord.fileSize),
    ext,
    contentType: fileRecord.contentType,
    downloadCount: share.downloadCount,
    ownerName: owner?.nickname || owner?.username || '织机创作者',
    shareCode: share.shareCode,
  };

  const resolvedStatusTitle = defaultShareStatusTitle(fileRecord.fileName, fileRecord.contentType);

  if (share.visibility === 'passcode') {
    if (verifyPasscodeHashCookie(req, share.shareCode, share.passcodeHash)) {
      sendHtml(
        res,
        200,
        renderSharePage({
          ...baseParams,
          statusTitle: resolvedStatusTitle,
          mode: 'public',
        }),
      );
      return;
    }

    let providedPasscode = parsedUrl.searchParams.get('passcode') || '';
    const isPost = req.method === 'POST';
    if (!providedPasscode && isPost) {
      const body = await parseBody<{ passcode?: string }>(req);
      providedPasscode = String(body.passcode || '');
    }

    if (providedPasscode) {
      if (verifyPasscode(providedPasscode, share.passcodeHash)) {
        const cookieHeader = `${filePassCookieName(share.shareCode)}=${encodeURIComponent(share.passcodeHash)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`;
        sendHtml(
          res,
          200,
          renderSharePage({
            ...baseParams,
            statusTitle: resolvedStatusTitle,
            mode: 'public',
          }),
          { 'Set-Cookie': cookieHeader },
        );
        return;
      }
      sendHtml(
        res,
        403,
        renderSharePage({
          ...baseParams,
          statusTitle: '口令校验失败',
          mode: 'passcode',
          errorMessage: '访问口令不正确，请重新输入。',
        }),
      );
      return;
    }

    sendHtml(
      res,
      200,
      renderSharePage({
        ...baseParams,
        statusTitle: '口令保护文件分享',
        mode: 'passcode',
      }),
    );
    return;
  }

  sendHtml(
    res,
    200,
    renderSharePage({
      ...baseParams,
      statusTitle: resolvedStatusTitle,
      mode: 'public',
    }),
  );
}

export async function handlePublicFileShareDownload(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: FileShareParsedUrl,
): Promise<void> {
  const match = parsedUrl.pathname.match(/^\/share\/file\/([^/]+)\/download$/);
  const shareCode = match ? decodeURIComponent(match[1]) : '';
  if (!shareCode) {
    sendErr(res, 404, 'Share link not found');
    return;
  }

  const share = await platformDB.getFileShareByCode(shareCode);
  if (!share || share.visibility === 'private') {
    sendErr(res, 403, '该文件未开启公开分享');
    return;
  }

  const fileRecord = await filesDB.getFileRecordByFileId(share.fileId);
  if (!fileRecord) {
    sendErr(res, 404, '原文件不存在');
    return;
  }

  if (share.visibility === 'passcode') {
    const unlockedByCookie = verifyPasscodeHashCookie(req, share.shareCode, share.passcodeHash);
    if (!unlockedByCookie) {
      let passcode = parsedUrl.searchParams.get('passcode') || '';
      if (!passcode && req.method === 'POST') {
        const body = await parseBody<{ passcode?: string }>(req);
        passcode = String(body.passcode || '');
      }
      if (!verifyPasscode(passcode, share.passcodeHash)) {
        const wantsHtml = (req.headers.accept || '').includes('text/html');
        if (wantsHtml) {
          const owner = await platformDB.getUserProfile(share.accountId);
          const ext = path.extname(fileRecord.fileName || '').replace(/^\./, '').toUpperCase() || 'DOCX';
          sendHtml(
            res,
            403,
            renderSharePage({
              statusTitle: '口令校验失败',
              fileName: fileRecord.fileName,
              fileSizeText: formatBytes(fileRecord.fileSize),
              ext,
              contentType: fileRecord.contentType,
              downloadCount: share.downloadCount,
              ownerName: owner?.nickname || owner?.username || '织机创作者',
              shareCode: share.shareCode,
              mode: 'passcode',
              errorMessage: '访问口令不正确，请重新输入。',
            }),
          );
          return;
        }
        sendErr(res, 403, '访问口令不正确');
        return;
      }
    }
  }

  const fileBuffer = fileStorage.readFile(fileRecord.fileId, fileRecord.accountId);
  if (!fileBuffer) {
    sendErr(res, 404, '文件内容不存在');
    return;
  }

  const inline =
    parsedUrl.searchParams.get('inline') === '1' ||
    parsedUrl.searchParams.get('preview') === '1';

  const isHead = req.method === 'HEAD';
  if (!inline && !isHead) {
    await platformDB.incrementFileShareDownload(share.shareCode);
  }
  const contentType = fileRecord.contentType || fileStorage.getContentTypeFromFileId(fileRecord.fileId);
  const encodedName = encodeURIComponent(fileRecord.fileName || 'document.docx');
  const dispositionType = inline ? 'inline' : 'attachment';
  const totalSize = fileBuffer.length;
  const baseHeaders: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Disposition': `${dispositionType}; filename="download${path.extname(fileRecord.fileName || '.docx')}"; filename*=UTF-8''${encodedName}`,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    ...(inline ? { 'Cache-Control': 'private, max-age=60' } : {}),
  };

  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
  if (rangeHeader && rangeHeader.startsWith('bytes=')) {
    const firstRange = rangeHeader.slice('bytes='.length).split(',')[0].trim();
    const [rawStart, rawEnd] = firstRange.split('-');
    let start: number;
    let end: number;
    if (rawStart === '' && rawEnd) {
      const suffixLen = Number.parseInt(rawEnd, 10);
      start = Number.isFinite(suffixLen) ? Math.max(0, totalSize - suffixLen) : 0;
      end = totalSize - 1;
    } else {
      start = Number.parseInt(rawStart, 10);
      end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${totalSize}` });
      res.end();
      return;
    }
    const clampedEnd = Math.min(end, totalSize - 1);
    const chunk = fileBuffer.subarray(start, clampedEnd + 1);
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${clampedEnd}/${totalSize}`,
      'Content-Length': String(chunk.length),
    });
    res.end(isHead ? undefined : chunk);
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': String(totalSize),
  });
  res.end(isHead ? undefined : fileBuffer);
}
