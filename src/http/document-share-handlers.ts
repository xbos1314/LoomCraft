import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { marked } from 'marked';
import * as documentsDB from '../db/documents.js';
import * as platformDB from '../db/platform.js';
import * as documentStorage from '../document/storage.js';
import { logger } from '../util/logger.js';

export interface DocShareRequestContext {
  accountId: string;
  username: string;
}

export interface DocShareParsedUrl {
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

function sendHtml(res: http.ServerResponse, status: number, html: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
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
  return createHash('sha256').update(`loomcraft_doc_share:${passcode.trim()}`).digest('hex');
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

function sanitizeRenderedMarkdownHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

export function formatDocShare(share: platformDB.DocumentShareRecord | null) {
  const visibility: platformDB.DocumentShareVisibility = share?.visibility || 'private';
  const shareCode = share?.shareCode || '';
  return {
    shareCode,
    visibility,
    hasPasscode: Boolean(share?.passcodeHash),
    viewCount: share?.viewCount || 0,
    shareUrl: share && visibility !== 'private' ? `/share/doc/${shareCode}` : '',
    downloadUrl: share && visibility === 'public' ? `/share/doc/${shareCode}/download` : '',
  };
}

export async function handleDocumentShareUpdate(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: DocShareParsedUrl,
  ctx: DocShareRequestContext,
): Promise<void> {
  try {
    const match = parsedUrl.pathname.match(/^\/document\/([^/]+)\/share$/);
    const documentId = match ? decodeURIComponent(match[1]) : '';
    if (!documentId) {
      sendErr(res, 400, '缺少 document_id');
      return;
    }

    const doc = await documentsDB.getDocumentById(documentId);
    if (!doc) {
      sendErr(res, 404, '文档不存在');
      return;
    }
    if (doc.accountId !== ctx.accountId) {
      sendErr(res, 403, '仅文档归属者可配置分享');
      return;
    }

    const body = await parseBody<{ visibility?: string; passcode?: string }>(req);
    const visRaw = String(body.visibility || 'private').trim();
    const visibility: platformDB.DocumentShareVisibility =
      visRaw === 'public' || visRaw === 'passcode' ? visRaw : 'private';

    const existing = await platformDB.getDocumentShareByDocumentId(documentId);
    let passcodeHash = existing?.passcodeHash || '';
    if (visibility === 'passcode') {
      const rawPass = String(body.passcode || '').trim();
      if (rawPass) {
        if (rawPass.length < 4 || rawPass.length > 32) {
          sendErr(res, 400, '访问口令长度需在 4-32 位之间');
          return;
        }
        passcodeHash = hashPasscode(rawPass);
      } else if (!passcodeHash) {
        sendErr(res, 400, '首次开启口令访问时请设置 4-32 位访问口令');
        return;
      }
    }

    const share = await platformDB.upsertDocumentShare({
      documentId,
      accountId: ctx.accountId,
      visibility,
      passcodeHash,
    });

    await platformDB.appendAuditLog({
      accountId: ctx.accountId,
      username: ctx.username,
      action: 'document.share_update',
      targetType: 'document',
      targetId: documentId,
      detail: { fileName: doc.fileName, visibility: share.visibility, shareCode: share.shareCode },
    });

    sendOk(res, { share: formatDocShare(share) });
  } catch (err) {
    logger.error(`handleDocumentShareUpdate failed: ${err}`);
    sendErr(res, 500, `更新文档分享设置失败: ${err}`);
  }
}

function renderGatePage(params: {
  title: string;
  badge: string;
  mode: 'passcode' | 'blocked';
  shareCode?: string;
  ownerName?: string;
  folder?: string;
  viewCount?: number;
  errorMessage?: string;
}): string {
  const safeTitle = escapeHtml(params.title);
  const safeBadge = escapeHtml(params.badge);
  const safeOwner = escapeHtml(params.ownerName || '织机创作者');
  const safeFolder = escapeHtml(params.folder || '个人知识库');
  const safeErr = escapeHtml(params.errorMessage || '');
  const code = encodeURIComponent(params.shareCode || '');

  const bodyBlock =
    params.mode === 'passcode'
      ? `<form method="POST" action="/share/doc/${code}" class="pass-form">
           ${safeErr ? `<div class="err-msg">${safeErr}</div>` : ''}
           <input type="password" name="passcode" class="pass-input" placeholder="请输入文档访问口令" required autocomplete="off" />
           <button type="submit" class="btn-primary">
             <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
             <span>验证口令并阅读文档</span>
           </button>
         </form>`
      : `<div class="blocked-tip">${safeErr || '该文档未开启公开分享或已被归属者关闭，请联系文档作者。'}</div>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} · 织机智造文档分享</title>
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
      background: rgba(15, 23, 42, 0.88);
      border: 1px solid rgba(129, 140, 248, 0.34);
      box-shadow: 0 28px 72px rgba(2, 6, 23, 0.65);
      text-align: center;
    }
    .brand {
      display: inline-flex;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(99, 102, 241, 0.16);
      border: 1px solid rgba(99, 102, 241, 0.35);
      color: #a5b4fc;
      font-size: 12px;
      font-weight: 700;
      margin-bottom: 18px;
    }
    .ico {
      width: 68px;
      height: 68px;
      margin: 0 auto 16px;
      border-radius: 20px;
      background: linear-gradient(135deg, #6366f1, #06b6d4);
      display: grid;
      place-items: center;
      color: #ffffff;
    }
    h1 { margin: 0 0 12px; font-size: 20px; line-height: 1.4; word-break: break-word; }
    .meta { display: flex; justify-content: center; gap: 8px; flex-wrap: wrap; margin-bottom: 22px; }
    .pill { padding: 4px 10px; border-radius: 999px; background: rgba(30, 41, 59, 0.8); border: 1px solid rgba(148, 163, 184, 0.2); color: #cbd5e1; font-size: 12px; }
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
    .btn-primary {
      width: 100%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 12px 18px;
      border-radius: 12px;
      border: none;
      background: linear-gradient(135deg, #6366f1 0%, #3b82f6 52%, #06b6d4 100%);
      color: #ffffff;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
    }
    .err-msg { padding: 9px 12px; border-radius: 10px; background: rgba(244, 63, 94, 0.16); border: 1px solid rgba(244, 63, 94, 0.4); color: #fda4af; font-size: 13px; }
    .blocked-tip { padding: 14px; border-radius: 12px; background: rgba(30, 41, 59, 0.72); color: #cbd5e1; font-size: 13.5px; line-height: 1.6; }
    .foot { margin-top: 22px; font-size: 11.5px; color: #64748b; }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">织机智造 · ${safeBadge}</div>
    <div class="ico">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
    </div>
    <h1>${safeTitle}</h1>
    ${
      params.mode === 'passcode'
        ? `<div class="meta"><span class="pill">${safeFolder}</span><span class="pill">作者：${safeOwner}</span><span class="pill">阅读 ${params.viewCount ?? 0} 次</span></div>`
        : ''
    }
    ${bodyBlock}
    <div class="foot">LoomCraft AI · 织机智造智能体创作平台</div>
  </div>
</body>
</html>`;
}

function renderDocumentReaderPage(params: {
  title: string;
  summary: string;
  folder: string;
  ownerName: string;
  viewCount: number;
  updatedAt: number;
  shareCode: string;
  passcode?: string;
  articleHtml: string;
}): string {
  const safeTitle = escapeHtml(params.title);
  const safeSummary = escapeHtml(params.summary);
  const safeFolder = escapeHtml(params.folder || '默认目录');
  const safeOwner = escapeHtml(params.ownerName || '织机创作者');
  const dateText = params.updatedAt
    ? new Date(params.updatedAt).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';
  const dlHref = `/share/doc/${encodeURIComponent(params.shareCode)}/download${params.passcode ? `?passcode=${encodeURIComponent(params.passcode)}` : ''}`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} · 织机智造文档分享</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: #f4f7fb;
      color: #0f172a;
      padding: 24px 16px 64px;
    }
    .shell { max-width: 860px; margin: 0 auto; }
    .topbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 18px;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 700;
      color: #4f46e5;
    }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 14px;
      border-radius: 10px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #0f172a;
      font-size: 13px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }
    .btn-primary {
      border-color: transparent;
      background: linear-gradient(135deg, #6366f1, #06b6d4);
      color: #ffffff;
    }
    .paper {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 20px;
      padding: 36px 40px;
      box-shadow: 0 18px 46px rgba(15, 23, 42, 0.06);
    }
    @media (max-width: 640px) { .paper { padding: 24px 20px; } }
    .doc-title { margin: 0 0 12px; font-size: 28px; line-height: 1.3; }
    .doc-summary { margin: 0 0 16px; color: #475569; font-size: 14.5px; line-height: 1.6; }
    .doc-meta {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      padding-bottom: 18px;
      margin-bottom: 24px;
      border-bottom: 1px solid #e2e8f0;
      font-size: 12.5px;
      color: #64748b;
    }
    .pill { padding: 3px 10px; border-radius: 999px; background: #eef2ff; color: #4f46e5; font-weight: 600; }
    .md-body { line-height: 1.8; font-size: 15px; color: #1e293b; }
    .md-body h1, .md-body h2, .md-body h3 { margin-top: 1.4em; margin-bottom: 0.6em; color: #0f172a; }
    .md-body h2 { padding-bottom: 6px; border-bottom: 1px solid #e2e8f0; }
    .md-body code { background: #f1f5f9; color: #4338ca; padding: 2px 6px; border-radius: 5px; font-size: 13px; }
    .md-body pre { background: #0f172a; color: #e2e8f0; padding: 16px; border-radius: 12px; overflow-x: auto; }
    .md-body pre code { background: transparent; color: inherit; padding: 0; }
    .md-body blockquote { margin: 14px 0; padding: 10px 16px; border-left: 4px solid #6366f1; background: #f8fafc; border-radius: 0 10px 10px 0; color: #475569; }
    .md-body table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 14px; }
    .md-body th, .md-body td { border: 1px solid #cbd5e1; padding: 9px 12px; text-align: left; }
    .md-body th { background: #f1f5f9; font-weight: 700; }
    @media print { .topbar { display: none; } body { background: #fff; padding: 0; } .paper { border: none; box-shadow: none; padding: 0; } }
  </style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <div class="brand">织机智造 · 文档在线分享</div>
      <div class="actions">
        <a class="btn btn-primary" href="${dlHref}">下载 Markdown (.md)</a>
        <button class="btn" onclick="window.print()">打印 / 另存 PDF</button>
      </div>
    </div>
    <article class="paper">
      <h1 class="doc-title">${safeTitle}</h1>
      ${safeSummary ? `<p class="doc-summary">${safeSummary}</p>` : ''}
      <div class="doc-meta">
        <span class="pill">${safeFolder}</span>
        <span>作者：${safeOwner}</span>
        ${dateText ? `<span>更新于 ${dateText}</span>` : ''}
        <span>阅读 ${params.viewCount} 次</span>
      </div>
      <div class="md-body">${params.articleHtml}</div>
    </article>
  </div>
</body>
</html>`;
}

export async function handlePublicDocumentSharePage(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: DocShareParsedUrl,
): Promise<void> {
  const match = parsedUrl.pathname.match(/^\/share\/doc\/([^/]+)$/);
  const shareCode = match ? decodeURIComponent(match[1]) : '';
  if (!shareCode) {
    sendHtml(res, 404, renderGatePage({ title: '分享链接无效', badge: '链接无效', mode: 'blocked', errorMessage: '分享链接无效' }));
    return;
  }

  const share = await platformDB.getDocumentShareByCode(shareCode);
  if (!share || share.visibility === 'private') {
    sendHtml(
      res,
      403,
      renderGatePage({
        title: '该文档未开启分享',
        badge: '分享已关闭',
        mode: 'blocked',
        errorMessage: '该文档当前为个人私有状态，仅归属者本人可见。',
      }),
    );
    return;
  }

  const doc = await documentsDB.getDocumentById(share.documentId);
  if (!doc) {
    sendHtml(res, 404, renderGatePage({ title: '文档已删除', badge: '文档不存在', mode: 'blocked', errorMessage: '原文档已被删除。' }));
    return;
  }

  const owner = await platformDB.getUserProfile(doc.accountId);
  const ownerName = owner?.nickname || owner?.username || '织机创作者';
  const title = doc.fileName.replace(/\.md$/i, '');

  let submittedPasscode = '';
  if (share.visibility === 'passcode') {
    submittedPasscode = parsedUrl.searchParams.get('passcode') || '';
    if (!submittedPasscode && req.method === 'POST') {
      const body = await parseBody<{ passcode?: string }>(req);
      submittedPasscode = String(body.passcode || '');
    }
    if (!submittedPasscode) {
      sendHtml(
        res,
        200,
        renderGatePage({
          title,
          badge: '口令保护文档',
          mode: 'passcode',
          shareCode: share.shareCode,
          ownerName,
          folder: doc.folder,
          viewCount: share.viewCount,
        }),
      );
      return;
    }
    if (!verifyPasscode(submittedPasscode, share.passcodeHash)) {
      sendHtml(
        res,
        403,
        renderGatePage({
          title,
          badge: '口令校验失败',
          mode: 'passcode',
          shareCode: share.shareCode,
          ownerName,
          folder: doc.folder,
          viewCount: share.viewCount,
          errorMessage: '访问口令不正确，请重新输入。',
        }),
      );
      return;
    }
  }

  await platformDB.incrementDocumentShareView(share.shareCode);
  const rawMd = documentStorage.readDocumentTextFile(doc.filePath).content || '';
  const rendered = sanitizeRenderedMarkdownHtml(marked.parse(rawMd || '*空白文档*', { async: false }) as string);

  sendHtml(
    res,
    200,
    renderDocumentReaderPage({
      title,
      summary: doc.summary || '',
      folder: doc.folder || '默认目录',
      ownerName,
      viewCount: share.viewCount + 1,
      updatedAt: doc.updatedAt,
      shareCode: share.shareCode,
      passcode: share.visibility === 'passcode' ? submittedPasscode : undefined,
      articleHtml: rendered,
    }),
  );
}

export async function handlePublicDocumentShareDownload(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: DocShareParsedUrl,
): Promise<void> {
  const match = parsedUrl.pathname.match(/^\/share\/doc\/([^/]+)\/download$/);
  const shareCode = match ? decodeURIComponent(match[1]) : '';
  if (!shareCode) {
    sendErr(res, 404, 'Share link not found');
    return;
  }

  const share = await platformDB.getDocumentShareByCode(shareCode);
  if (!share || share.visibility === 'private') {
    sendErr(res, 403, '该文档未开启公开分享');
    return;
  }

  const doc = await documentsDB.getDocumentById(share.documentId);
  if (!doc) {
    sendErr(res, 404, '原文档不存在');
    return;
  }

  if (share.visibility === 'passcode') {
    let passcode = parsedUrl.searchParams.get('passcode') || '';
    if (!passcode && req.method === 'POST') {
      const body = await parseBody<{ passcode?: string }>(req);
      passcode = String(body.passcode || '');
    }
    if (!verifyPasscode(passcode, share.passcodeHash)) {
      sendErr(res, 403, '访问口令不正确');
      return;
    }
  }

  const content = documentStorage.readDocumentTextFile(doc.filePath).content || '';
  const buf = Buffer.from(content, 'utf-8');
  const fileName = doc.fileName.toLowerCase().endsWith('.md') ? doc.fileName : `${doc.fileName}.md`;
  res.writeHead(200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Content-Length': String(buf.length),
    'Content-Disposition': `attachment; filename="document.md"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}
