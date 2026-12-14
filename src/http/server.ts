import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { logger } from "../util/logger.js";
import { DEFAULT_BODY_LIMIT, UPLOAD_BODY_LIMIT, readBody } from "./body-limit.js";
import { HttpError } from "./http-error.js";
import { generateAuthToken, getAccountIdFromAuth, generateDownloadToken, verifyAuthToken, verifyDownloadToken } from "../auth/token.js";
import { authenticateUser, updateChatClawAccountAvatar, loadChatClawAccount, resolveChatClawStateDir, listAllowedAgentIds, canAccountAccessAgent } from "../auth/accounts.js";
import { canUserAccessAgentWithRbac, canUserRunAgentWithProfile, canUserUseModelWithProfile, filterAllowedModelsForProfile, getUserAuthProfile, isUserActive } from "../auth/rbac.js";
import { getAgentSessionActivity, isAgentSessionBusy } from "../agent/activity-publisher.js";
import * as platformDB from "../db/platform.js";
import * as messageDB from "../db/message.js";
import * as filesDB from "../db/files.js";
import { getAgentConfig, getConfiguredAgentsList, initAgentConfigStore } from "../agent/agent-config-store.js";
import { getAgentEngine } from "../engine/runtime-registry.js";
import { getSessionStore } from "../engine/session/session-store.js";
import { getCorsOrigins, getLoginCaptchaMode, getWebDistOverride, isPlaintextLoginAllowed, isTrustProxyEnabled } from "../config/env.js";
import { describeCredentialPublicKeys } from "../auth/credential-key.js";
import { envelopeFailureMessage, openCredentialEnvelope } from "../auth/credential-envelope.js";
import { applySecurityHeaders, buildAuthCookie, buildClearedAuthCookie, isPlaintextLoginRejected, isTransportSecure } from "./security.js";
import { cacheControlForWebAsset, sendStaticAsset } from "./static-assets.js";
import { describeSliderCaptcha, issueSliderChallenge, verifySliderCaptcha } from "../auth/slider-captcha.js";
import { takeIssueToken } from "../auth/issue-rate-limit.js";
import { isLoginCaptchaRequired } from "../auth/captcha-policy.js";
import { resolveClientIp } from "../auth/client-ip.js";
import { clearLoginFailures, getLoginThrottle, recordLoginFailure } from "../auth/login-throttle.js";
import { listAgentModelOptions } from "../engine/llm/model-registry.js";
import * as fileStorage from "../media/fileStorage.js";
import { getAccountTypingStates } from "../typing/state.js";
import { handleMemoVoice, handleMemoList, handleMemoGet, handleMemoSend, handleMemoUpdate, handleMemoDelete, handleVoiceDownload } from "./memo-handlers.js";
import {
  handleSessionContext,
  handleSessionCreate,
  handleSessionDelete,
  handleSessionList,
  handleSessionLiveTrace,
  handleSessionQueueGet,
  handleSessionUpdate,
} from "./session-handlers.js";
import { handleStudioSuggestions } from "./studio-handlers.js";
import { handleFileSystemList } from "./filesystem-handlers.js";
import { handleLocalFileMeta, handleLocalFileText, handleLocalFileView } from "./local-file-handlers.js";
import { handleSystemDiskUsage, handleSystemOverview, handleSystemProcesses } from "./system-handlers.js";
import { handlePetAsset, handlePetManifest, handlePetSelection, handlePetsList } from "../pets/http-handlers.js";
import {
  handleDocumentAcl,
  handleDocumentAiConvertWord,
  handleDocumentCreate,
  handleDocumentDelete,
  handleDocumentExportWord,
  handleDocumentFile,
  handleDocumentGet,
  handleDocumentList,
  handleDocumentSend,
  handleDocumentTasks,
  handleDocumentUpdate,
  handleDocumentWordExports,
  handleDocumentWordTemplates,
} from "./document-handlers.js";
import {
  handleAdminAuditLogs,
  handleAdminAuditLogsDelete,
  handleAdminOverview,
  handleAdminRoleCreate,
  handleAdminRoleDelete,
  handleAdminRoleList,
  handleAdminRoleMembersUpdate,
  handleAdminRoleResources,
  handleAdminRoleUpdate,
  handleAdminSeedDemo,
  handleAdminUserCreate,
  handleAdminUserDelete,
  handleAdminUserList,
  handleAdminUserResetPassword,
  handleAdminUserUpdate,
  handleAuthMe,
  handleDirectoryUsers,
} from "./admin-handlers.js";
import {
  ensureBuiltInAgentForUser,
  extractModelString,
  handleCloneManagedAgent,
  handleCreateManagedAgent,
  handleDeleteManagedAgent,
  handleGetManagedAgent,
  handleListManagedAgents,
  handleReviewManagedAgent,
  handleSetAgentFeatured,
  handleToggleAgentStudioPin,
  handleUpdateManagedAgent,
  migrateAllUsersBuiltInAgents,
} from "./agent-handlers.js";
import {
  handleModelItemCreate,
  handleModelItemDelete,
  handleModelItemUpdate,
  handleModelProviderCreate,
  handleModelProviderDelete,
  handleModelProviderTest,
  handleModelProviderUpdate,
  handleModelsOverview,
  handleModelsUpdateDefaults,
} from "./model-handlers.js";
import {
  handleDocumentShareUpdate,
  handlePublicDocumentShareDownload,
  handlePublicDocumentSharePage,
} from "./document-share-handlers.js";
import {
  handleFileShareUpdate,
  handleManagedFilesList,
  handlePublicFileShareDownload,
  handlePublicFileSharePage,
} from "./file-share-handlers.js";
import {
  handleMinigameSdk,
  handlePromoRender,
  handlePromoRenderAssetDelete,
  handlePromoRenderAssetDownload,
  handlePromoRenderJobGet,
  handlePromoRendersList,
  handleProjectAccessRequest,
  handleProjectAccessRequestDecide,
  handleProjectAclGet,
  handleProjectAclUpdate,
  handleProjectCoverGet,
  handleProjectCreate,
  handleProjectGet,
  handleProjectList,
  handleProjectPublish,
  handleProjectRemix,
  handleProjectReview,
  handleProjectRollback,
  handleProjectRuntimePublic,
  handleProjectUnlockPasscode,
  handleProjectUnpublish,
  handleProjectUpdateMeta,
  handleShowcaseList,
} from "./project-handlers.js";
import {
  handleMiniprogramCreate,
  handleMiniprogramBuild,
  handleMiniprogramCustomApiRequest,
  handleMiniprogramDelete,
  handleMiniprogramFileDelete,
  handleMiniprogramFileRead,
  handleMiniprogramFileUpload,
  handleMiniprogramGet,
  handleMiniprogramList,
  handleMiniprogramPublic,
  handleMiniprogramProjectFiles,
  handleMiniprogramReload,
  handleMiniprogramRevise,
  handleMiniprogramSend,
  handleMiniprogramTasks,
  handleMiniprogramUpdateProfile,
} from "./miniprogram-handlers.js";

// ============ Types ============

interface HttpServerOptions {
  port: number;
  log?: (...args: unknown[]) => void;
}

export interface ParsedUrl {
  pathname: string;
  searchParams: URLSearchParams;
}

export interface RequestContext {
  accountId: string;
  username: string;
}

// ============ HTTP Server ============

export async function startHttpServer(options: HttpServerOptions): Promise<http.Server> {
  const { port, log } = options;

  // Defensive: the roster is served from platform.db, so make sure it is hydrated.
  await initAgentConfigStore();

  // Idempotent multi-tenant agent isolation bootstrap: assign milo/nova/astra to root and provision 1 locked built-in agent per account
  void migrateAllUsersBuiltInAgents().catch((err) => {
    logger.warn(`migrateAllUsersBuiltInAgents on startup failed: ${err}`);
  });

  serverInstance = http.createServer(async (req, res) => {
    // Transport hardening first: everything below may add headers, but nothing
    // should be able to omit these.
    applySecurityHeaders(res, req);

    // CORS headers
    const corsConfig = getCorsOrigins();
    const reqOrigin = req.headers.origin;
    if (corsConfig === "*") {
      res.setHeader("Access-Control-Allow-Origin", "*");
    } else if (reqOrigin) {
      const allowed = corsConfig.split(",").map((s) => s.trim()).filter(Boolean);
      if (allowed.includes(reqOrigin)) {
        res.setHeader("Access-Control-Allow-Origin", reqOrigin);
        res.setHeader("Vary", "Origin");
      }
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, Content-Length, Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const parsedUrl = parseUrl(req.url || "/");
      const ctx = await authenticateRequest(req);

      // Route handling
      if (parsedUrl.pathname === "/" && (req.method === "GET" || req.method === "HEAD")) {
        res.writeHead(302, { Location: "/web/" });
        res.end();
      } else if (
        (parsedUrl.pathname === "/plaza" || parsedUrl.pathname === "/plaza/") &&
        (req.method === "GET" || req.method === "HEAD")
      ) {
        handleWebConsoleStatic(res, req, { pathname: "/web/", searchParams: parsedUrl.searchParams });
      } else if ((parsedUrl.pathname === "/web" || parsedUrl.pathname.startsWith("/web/")) && (req.method === "GET" || req.method === "HEAD")) {
        handleWebConsoleStatic(res, req, parsedUrl);
      } else if (parsedUrl.pathname === "/health") {
        handleHealth(res);
      } else if (parsedUrl.pathname === "/auth" && req.method === "POST") {
        await handleAuth(res, req, ctx);
      } else if (parsedUrl.pathname === "/auth/captcha/config" && req.method === "GET") {
        handleLoginCaptchaConfig(res);
      } else if (parsedUrl.pathname === "/auth/captcha" && req.method === "GET") {
        handleLoginCaptchaChallenge(res, req);
      } else if (parsedUrl.pathname === "/auth/pubkey" && req.method === "GET") {
        handleAuthPubkey(res);
      } else if (parsedUrl.pathname === "/auth/logout" && req.method === "POST") {
        res.setHeader("Set-Cookie", buildClearedAuthCookie(isTransportSecure(req)));
        sendJson(res, 200, { code: 0, data: { loggedOut: true } });
      } else if (parsedUrl.pathname === "/api/auth/me" && req.method === "GET") {
        await handleAuthMe(res, req, ctx);
      } else if (parsedUrl.pathname === "/api/directory/users" && req.method === "GET") {
        await handleDirectoryUsers(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/admin/overview" && req.method === "GET") {
        await handleAdminOverview(res, req, ctx);
      } else if (parsedUrl.pathname === "/api/admin/seed-demo" && req.method === "POST") {
        await handleAdminSeedDemo(res, req, ctx);
      } else if (parsedUrl.pathname === "/api/admin/audit-logs" && req.method === "GET") {
        await handleAdminAuditLogs(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/admin/audit-logs/batch-delete" && req.method === "POST") {
        await handleAdminAuditLogsDelete(res, req, ctx);
      } else if (parsedUrl.pathname === "/api/admin/users" && req.method === "GET") {
        await handleAdminUserList(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/admin/users" && req.method === "POST") {
        await handleAdminUserCreate(res, req, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/admin\/users\/[^/]+\/reset-password$/) && req.method === "POST") {
        await handleAdminUserResetPassword(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/admin\/users\/[^/]+$/) && req.method === "PUT") {
        await handleAdminUserUpdate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/admin\/users\/[^/]+$/) && req.method === "DELETE") {
        await handleAdminUserDelete(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/admin/roles" && req.method === "GET") {
        await handleAdminRoleList(res, req, ctx);
      } else if (parsedUrl.pathname === "/api/admin/roles" && req.method === "POST") {
        await handleAdminRoleCreate(res, req, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/admin\/roles\/[^/]+\/resources$/) && req.method === "GET") {
        await handleAdminRoleResources(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/admin\/roles\/[^/]+\/members$/) && req.method === "PUT") {
        await handleAdminRoleMembersUpdate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/admin\/roles\/[^/]+$/) && req.method === "PUT") {
        await handleAdminRoleUpdate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/admin\/roles\/[^/]+$/) && req.method === "DELETE") {
        await handleAdminRoleDelete(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/showcase" && req.method === "GET") {
        await handleShowcaseList(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/projects" && req.method === "GET") {
        await handleProjectList(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/projects/create" && req.method === "POST") {
        await handleProjectCreate(res, req, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/meta$/) && req.method === "PATCH") {
        await handleProjectUpdateMeta(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/publish$/) && req.method === "POST") {
        await handleProjectPublish(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/remix$/) && req.method === "POST") {
        await handleProjectRemix(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/review$/) && req.method === "POST") {
        await handleProjectReview(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/unpublish$/) && req.method === "POST") {
        await handleProjectUnpublish(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/rollback$/) && req.method === "POST") {
        await handleProjectRollback(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/acl$/) && req.method === "GET") {
        await handleProjectAclGet(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/acl$/) && req.method === "PUT") {
        await handleProjectAclUpdate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/access-request$/) && req.method === "POST") {
        await handleProjectAccessRequest(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/access-requests\/[^/]+\/decide$/) && req.method === "POST") {
        await handleProjectAccessRequestDecide(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/unlock-passcode$/) && req.method === "POST") {
        await handleProjectUnlockPasscode(res, req, parsedUrl);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+\/cover$/) && (req.method === "GET" || req.method === "HEAD")) {
        await handleProjectCoverGet(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/projects\/[^/]+$/) && req.method === "GET") {
        await handleProjectGet(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/minigame\/[^/]+\/sdk\/[^/]+$/)) {
        await handleMinigameSdk(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/minigame\/[^/]+\/.+$/)) {
        await handleMiniprogramCustomApiRequest(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/dashboard\/[^/]+\/.+$/)) {
        await handleMiniprogramCustomApiRequest(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/slides\/[^/]+\/.+$/)) {
        await handleMiniprogramCustomApiRequest(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/scene3d\/[^/]+\/.+$/)) {
        await handleMiniprogramCustomApiRequest(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/promo\/[^/]+\/renders$/) && req.method === "GET") {
        await handlePromoRendersList(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/promo\/[^/]+\/renders\/(video|poster)$/) && req.method === "GET") {
        await handlePromoRenderAssetDownload(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/promo\/[^/]+\/renders\/(video|poster)$/) && req.method === "DELETE") {
        await handlePromoRenderAssetDelete(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/promo\/[^/]+\/render-jobs\/[^/]+$/) && req.method === "GET") {
        await handlePromoRenderJobGet(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/promo\/[^/]+\/render-video$/) && req.method === "POST") {
        await handlePromoRender(res, req, parsedUrl, ctx, "video");
      } else if (parsedUrl.pathname.match(/^\/api\/promo\/[^/]+\/render-poster$/) && req.method === "POST") {
        await handlePromoRender(res, req, parsedUrl, ctx, "poster");
      } else if (parsedUrl.pathname.match(/^\/api\/promo\/[^/]+\/.+$/)) {
        await handleMiniprogramCustomApiRequest(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/files/refresh-download-token" && req.method === "POST") {
        await handleRefreshDownloadToken(res, req, ctx);
      } else if (parsedUrl.pathname.match(/^\/pets\/assets\/[^/]+$/) && req.method === "GET") {
        await handlePetAsset(res, req, parsedUrl);
      } else if (parsedUrl.pathname === "/pets" && req.method === "GET") {
        await handlePetsList(res, req, ctx!);
      } else if (parsedUrl.pathname === "/pets/selected" && req.method === "PUT") {
        await handlePetSelection(res, req, ctx!);
      } else if (parsedUrl.pathname.match(/^\/pets\/[^/]+\/manifest$/) && req.method === "GET") {
        await handlePetManifest(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname === "/filesystem/list" && req.method === "GET") {
        await handleFileSystemList(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/system/overview" && req.method === "GET") {
        await handleSystemOverview(res, req, ctx);
      } else if (parsedUrl.pathname === "/system/processes" && req.method === "GET") {
        await handleSystemProcesses(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/system/disk-usage" && req.method === "GET") {
        await handleSystemDiskUsage(res, req, ctx);
      } else if (parsedUrl.pathname === "/agents" && req.method === "GET") {
        await handleGetAgents(res, req, ctx);
      } else if (parsedUrl.pathname === "/api/agents" && req.method === "GET") {
        await handleListManagedAgents(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname === "/api/agents" && req.method === "POST") {
        await handleCreateManagedAgent(res, req, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/api\/agents\/[^/]+\/clone$/) && req.method === "POST") {
        await handleCloneManagedAgent(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/api\/agents\/[^/]+\/studio-pin$/) && req.method === "POST") {
        await handleToggleAgentStudioPin(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/api\/agents\/[^/]+\/review$/) && req.method === "POST") {
        await handleReviewManagedAgent(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/api\/agents\/[^/]+\/featured$/) && req.method === "POST") {
        await handleSetAgentFeatured(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/api\/agents\/[^/]+$/) && req.method === "GET") {
        await handleGetManagedAgent(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/api\/agents\/[^/]+$/) && req.method === "PUT") {
        await handleUpdateManagedAgent(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/api\/agents\/[^/]+$/) && req.method === "DELETE") {
        await handleDeleteManagedAgent(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname === "/agent/models" && req.method === "GET") {
        await handleAgentModels(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/models/overview" && req.method === "GET") {
        await handleModelsOverview(res, req, ctx);
      } else if (parsedUrl.pathname === "/api/models/defaults" && req.method === "PUT") {
        await handleModelsUpdateDefaults(res, req, ctx);
      } else if (parsedUrl.pathname === "/api/models/providers" && req.method === "POST") {
        await handleModelProviderCreate(res, req, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/models\/providers\/[^/]+\/test$/) && req.method === "POST") {
        await handleModelProviderTest(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/models\/providers\/[^/]+\/models$/) && req.method === "POST") {
        await handleModelItemCreate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/models\/providers\/[^/]+\/models\/.+$/) && req.method === "PUT") {
        await handleModelItemUpdate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/models\/providers\/[^/]+\/models\/.+$/) && req.method === "DELETE") {
        await handleModelItemDelete(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/models\/providers\/[^/]+$/) && req.method === "PUT") {
        await handleModelProviderUpdate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/models\/providers\/[^/]+$/) && req.method === "DELETE") {
        await handleModelProviderDelete(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/studio/suggestions" && req.method === "GET") {
        await handleStudioSuggestions(res, req, ctx);
      } else if (parsedUrl.pathname === "/sessions" && req.method === "GET") {
        await handleSessionList(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/sessions" && req.method === "POST") {
        await handleSessionCreate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/sessions\/[^/]+\/queue$/) && req.method === "GET") {
        await handleSessionQueueGet(res, req, parsedUrl, ctx);
      } else if (
        parsedUrl.pathname.match(/^(?:\/api)?\/sessions\/[^/]+\/live-trace$/) &&
        req.method === "GET"
      ) {
        // Read-only recovery path for a refresh mid-turn. Both `/api/...` (web /
        // mobile) and the bare `/sessions/...` family are served by one handler.
        await handleSessionLiveTrace(res, req, parsedUrl, ctx);
      } else if (
        parsedUrl.pathname.match(/^(?:\/api)?\/sessions\/[^/]+\/context$/) &&
        req.method === "GET"
      ) {
        // Read-only context-budget badge (estimated tokens / window / threshold).
        await handleSessionContext(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/sessions\/[^/]+$/) && req.method === "PATCH") {
        await handleSessionUpdate(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/sessions\/[^/]+$/) && req.method === "DELETE") {
        await handleSessionDelete(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/messages/unread-count" && req.method === "GET") {
        await handleGetUnreadCount(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/messages/sync" && req.method === "GET") {
        await handleSyncMessages(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/messages/read" && req.method === "POST") {
        await handleMarkRead(res, req, ctx);
      } else if (parsedUrl.pathname.startsWith("/messages") && req.method === "GET") {
        await handleGetMessages(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/messages" && req.method === "DELETE") {
        await handleClearMessages(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/messages\/[^/]+$/) && req.method === "DELETE") {
        await handleDeleteMessage(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/messages\/[^/]+$/) && req.method === "PATCH") {
        await handleUpdateMessage(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/files" && req.method === "GET") {
        await handleGetFiles(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/api/files" && req.method === "GET") {
        await handleManagedFilesList(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/api\/files\/[^/]+\/share$/) && req.method === "PUT") {
        await handleFileShareUpdate(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/share\/file\/[^/]+$/) && (req.method === "GET" || req.method === "POST")) {
        await handlePublicFileSharePage(res, req, parsedUrl);
      } else if (parsedUrl.pathname.match(/^\/share\/file\/[^/]+\/download$/) && (req.method === "GET" || req.method === "POST" || req.method === "HEAD")) {
        await handlePublicFileShareDownload(res, req, parsedUrl);
      } else if (parsedUrl.pathname === "/files/upload" && req.method === "POST") {
        await handleUploadFile(res, req, ctx);
      } else if (parsedUrl.pathname === "/files/local/meta" && req.method === "GET") {
        await handleLocalFileMeta(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/files/local/text" && req.method === "GET") {
        await handleLocalFileText(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/files/local/view" && req.method === "GET") {
        await handleLocalFileView(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/files/batch-delete" && req.method === "POST") {
        await handleBatchDeleteFiles(res, req, ctx);
      } else if (parsedUrl.pathname.match(/^\/files\/download\/[^/]+\/[^/]+$/) && (req.method === "GET" || req.method === "HEAD")) {
        await handleDownloadFile(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/files\/[^/]+$/) && req.method === "DELETE") {
        await handleDeleteFile(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname === "/users/avatar" && req.method === "POST") {
        await handleUpdateAvatar(res, req, ctx);
      } else if (parsedUrl.pathname === "/users/info" && req.method === "GET") {
        await handleGetUserInfo(res, req, ctx);
      } else if (parsedUrl.pathname === "/memo/voice" && req.method === "POST") {
        await handleMemoVoice(res, req, ctx!);
      } else if (parsedUrl.pathname === "/memo/list" && req.method === "GET") {
        await handleMemoList(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/memo\/[^/]+$/) && req.method === "GET") {
        await handleMemoGet(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/memo\/[^/]+\/send$/) && req.method === "POST") {
        await handleMemoSend(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/memo\/[^/]+$/) && req.method === "PUT") {
        await handleMemoUpdate(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/memo\/[^/]+$/) && req.method === "DELETE") {
        await handleMemoDelete(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname === "/document" && req.method === "POST") {
        await handleDocumentCreate(res, req, ctx!);
      } else if (parsedUrl.pathname === "/document/list" && req.method === "GET") {
        await handleDocumentList(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname === "/document/word-templates" && req.method === "GET") {
        await handleDocumentWordTemplates(res, req, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+\/export-word$/) && req.method === "POST") {
        await handleDocumentExportWord(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+\/ai-convert-word$/) && req.method === "POST") {
        await handleDocumentAiConvertWord(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+\/word-exports$/) && req.method === "GET") {
        await handleDocumentWordExports(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+\/share$/) && req.method === "PUT") {
        await handleDocumentShareUpdate(res, req, parsedUrl, requireAuth(ctx));
      } else if (parsedUrl.pathname.match(/^\/share\/doc\/[^/]+$/) && (req.method === "GET" || req.method === "POST")) {
        await handlePublicDocumentSharePage(res, req, parsedUrl);
      } else if (parsedUrl.pathname.match(/^\/share\/doc\/[^/]+\/download$/) && (req.method === "GET" || req.method === "POST")) {
        await handlePublicDocumentShareDownload(res, req, parsedUrl);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+$/) && req.method === "GET") {
        await handleDocumentGet(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+\/send$/) && req.method === "POST") {
        await handleDocumentSend(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+\/tasks$/) && req.method === "GET") {
        await handleDocumentTasks(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+\/acl$/) && (req.method === "GET" || req.method === "PUT")) {
        await handleDocumentAcl(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+\/file$/) && (req.method === "GET" || req.method === "PUT")) {
        await handleDocumentFile(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+$/) && req.method === "PUT") {
        await handleDocumentUpdate(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/document\/[^/]+$/) && req.method === "DELETE") {
        await handleDocumentDelete(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname === "/api/miniprogram/create" && req.method === "POST") {
        await handleMiniprogramCreate(res, req, ctx!);
      } else if (parsedUrl.pathname === "/api/miniprogram/list" && req.method === "GET") {
        await handleMiniprogramList(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+$/) && req.method === "GET") {
        await handleMiniprogramGet(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/send$/) && req.method === "POST") {
        await handleMiniprogramSend(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/profile$/) && req.method === "PATCH") {
        await handleMiniprogramUpdateProfile(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+$/) && req.method === "DELETE") {
        await handleMiniprogramDelete(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/build$/) && req.method === "POST") {
        await handleMiniprogramBuild(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/reload$/) && req.method === "POST") {
        await handleMiniprogramReload(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/revise$/) && req.method === "POST") {
        await handleMiniprogramRevise(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/tasks$/) && req.method === "GET") {
        await handleMiniprogramTasks(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/project-files$/) && (req.method === "GET" || req.method === "PUT")) {
        await handleMiniprogramProjectFiles(res, req, parsedUrl, ctx!);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/file\/upload$/) && req.method === "POST") {
        await handleMiniprogramFileUpload(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/file\/[^/]+$/) && req.method === "GET") {
        await handleMiniprogramFileRead(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/file\/[^/]+$/) && req.method === "DELETE") {
        await handleMiniprogramFileDelete(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.match(/^\/api\/miniprogram\/[^/]+\/.+$/)) {
        await handleMiniprogramCustomApiRequest(res, req, parsedUrl, ctx);
      } else if (parsedUrl.pathname.startsWith("/miniprogram/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "miniapp" });
      } else if (parsedUrl.pathname.startsWith("/minigame/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "minigame" });
      } else if (parsedUrl.pathname.startsWith("/dashboard/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "dashboard" });
      } else if (parsedUrl.pathname.startsWith("/slides/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "slides" });
      } else if (parsedUrl.pathname.startsWith("/scene3d/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "scene3d" });
      } else if (parsedUrl.pathname.startsWith("/promo/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "promo" });
      } else if (parsedUrl.pathname.startsWith("/preview/miniapp/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "miniapp", isPreview: true });
      } else if (parsedUrl.pathname.startsWith("/preview/minigame/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "minigame", isPreview: true });
      } else if (parsedUrl.pathname.startsWith("/preview/dashboard/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "dashboard", isPreview: true });
      } else if (parsedUrl.pathname.startsWith("/preview/slides/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "slides", isPreview: true });
      } else if (parsedUrl.pathname.startsWith("/preview/scene3d/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "scene3d", isPreview: true });
      } else if (parsedUrl.pathname.startsWith("/preview/promo/") && req.method === "GET") {
        await handleProjectRuntimePublic(res, req, parsedUrl, ctx, { routeKind: "promo", isPreview: true });
      } else if (parsedUrl.pathname.startsWith("/voices/download/") && req.method === "GET") {
        await handleVoiceDownload(res, req, parsedUrl, ctx!);
      } else {
        sendJson(res, 404, { error: "Not found" });
      }
    } catch (err) {
      if (err instanceof HttpError) {
        // A rejected body was drained, not consumed; tell the client to close so
        // the unread remainder cannot be mistaken for the next request.
        if (err.statusCode === 413) res.setHeader("Connection", "close");
        sendJson(res, err.statusCode, { error: err.message });
      } else {
        logger.error(`HTTP request error: ${err}`);
        sendJson(res, 500, { error: "Internal server error" });
      }
    }
  });

  return new Promise((resolve) => {
    serverInstance!.listen(port, () => {
      log?.(`HTTP server listening on port ${port}`);
      resolve(serverInstance!);
    });
  });
}

async function handleAgentModels(res: http.ServerResponse, _req: http.IncomingMessage, parsedUrl: ParsedUrl, authCtx: RequestContext | null): Promise<void> {
  try {
    if (!authCtx) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }
    const agentId = String(parsedUrl.searchParams.get("agent_id") || "").trim();
    if (agentId && !(await canUserAccessAgentWithRbac(authCtx.accountId, agentId))) {
      sendJson(res, 403, { error: "Agent not allowed" });
      return;
    }
    // Session preference now comes from the engine's own session store.
    const pref = agentId
      ? await getAgentEngine().getSessionPreference(authCtx.accountId, agentId)
      : { model: '' };
    // Thinking depth is not a selection: it comes from the model (or platform)
    // configuration, so the client is told only which model is active.
    const selection = { model: pref.model };
    const profile = await getUserAuthProfile(authCtx.accountId);
    const allModels = await listAgentModelOptions(agentId || undefined);
    const models = filterAllowedModelsForProfile(profile, allModels);
    const safeSelection = { ...selection };
    const selectionAvailable =
      Boolean(safeSelection.model) &&
      canUserUseModelWithProfile(profile, safeSelection.model) &&
      models.some((m) => m.model === safeSelection.model);
    if (safeSelection.model && !selectionAvailable) {
      safeSelection.model = models.find((m) => m.is_default)?.model || models[0]?.model || "";
    }
    const sessionId = String(parsedUrl.searchParams.get("session_id") || "").trim();
    const sessionActivity = agentId
      ? getAgentSessionActivity(authCtx.accountId, agentId, sessionId || undefined)
      : null;
    sendJson(res, 200, {
      code: 0,
      data: {
        models,
        selection: safeSelection,
        session: {
          session_id: sessionId || undefined,
          busy: agentId ? isAgentSessionBusy(authCtx.accountId, agentId, sessionId || undefined) : false,
          activity: sessionActivity,
        },
      },
    });
  } catch (err) {
    logger.error(`Failed to get agent models: ${err}`);
    sendJson(res, 500, { error: "Failed to get agent models" });
  }
}

// ============ URL Parsing ============

function parseUrl(urlStr: string): ParsedUrl {
  const [pathname, search] = urlStr.split("?");
  return {
    pathname: pathname || "/",
    searchParams: new URLSearchParams(search || ""),
  };
}

// ============ Authentication ============

async function authenticateRequest(req: http.IncomingMessage): Promise<RequestContext | null> {
  const authHeader = req.headers.authorization;
  let accountId = getAccountIdFromAuth(authHeader);

  if (!accountId && req.headers.cookie) {
    for (const part of String(req.headers.cookie).split(";")) {
      const trimmed = part.trim();
      if (trimmed.startsWith("loomcraft_auth_token=")) {
        const raw = trimmed.slice("loomcraft_auth_token=".length);
        try {
          const payload = verifyAuthToken(decodeURIComponent(raw));
          if (payload?.accountId) {
            accountId = payload.accountId;
            break;
          }
        } catch {
          // ignore malformed cookie
        }
      }
    }
  }

  if (!accountId) {
    return null;
  }

  const account = loadChatClawAccount(accountId);
  return {
    accountId,
    username: account?.username || accountId,
  };
}

export function requireAuth(ctx: RequestContext | null): RequestContext {
  if (!ctx) {
    throw new HttpError(401, "Unauthorized");
  }
  return ctx;
}

export { HttpError } from "./http-error.js";

// ============ Request Body Parsing ============

/**
 * Parse a JSON request body.
 *
 * `limit` defaults to `DEFAULT_BODY_LIMIT`; upload paths pass
 * `UPLOAD_BODY_LIMIT` because they carry base64 payloads.
 */
export async function parseBody<T>(req: http.IncomingMessage, limit: number = DEFAULT_BODY_LIMIT): Promise<T> {
  const raw = await readBody(req, limit);
  if (raw.length === 0) return {} as T;
  try {
    return JSON.parse(raw.toString("utf8")) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

// ============ Response Helpers ============

export function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

// ============ MIME Type Helper ============

const MIME_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".zip": "application/zip",
  ".txt": "text/plain",
  ".html": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".cjs": "application/javascript",
  ".json": "application/json",
  ".xml": "application/xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

export function getMimeTypeFromFileName(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return MIME_TYPES[ext] || "application/octet-stream";
}

// ============ Route Handlers ============

function handleHealth(res: http.ServerResponse): void {
  sendJson(res, 200, {
    status: "ok",
    platform: "织机智造 AI 智能体创作平台",
    mode: "standalone",
    version: process.env.LOOMCRAFT_VERSION || "0.1.0",
    timestamp: Date.now(),
  });
}

function resolveWebDistDir(): string {
  if (cachedWebDistDir) return cachedWebDistDir;
  const candidates: string[] = [];
  const webDistOverride = getWebDistOverride();
  if (webDistOverride) {
    candidates.push(path.resolve(webDistOverride));
  }
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(
    path.resolve(currentDir, "../../web/dist"),
    path.resolve(currentDir, "../../../web/dist"),
    path.resolve(process.cwd(), "web/dist"),
  );
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      cachedWebDistDir = dir;
      return dir;
    }
  }
  return candidates[0];
}

/** Resolved once: the directory does not move while the process runs, and this
 *  used to cost four `existsSync` calls on every static request. */
let cachedWebDistDir: string | null = null;

const CREDENTIAL_KEY_MARKER = /<script type="application\/json" id="lc-cred-key">[\s\S]*?<\/script>/;

/**
 * Inline the credential public keys into the SPA shell.
 *
 * This is a preload, not a source of truth: `GET /auth/pubkey` stays canonical
 * and the client falls back to it whenever the snapshot is missing or stale.
 * Inlining wins three things over a bundled key — no extra round trip before
 * the first login, the key tracks the deployment instead of the build (the
 * shell is `no-store`, bundles are cached for weeks), and rotation needs no
 * front-end rebuild.
 *
 * `application/json` matters: the browser never executes it, so a strict CSP
 * needs no `unsafe-inline` for this block. `<` is escaped so a crafted key can
 * never close the tag.
 */
function injectCredentialKeys(html: Buffer): Buffer {
  const text = html.toString("utf8");
  if (!CREDENTIAL_KEY_MARKER.test(text)) return html;

  let payload: string;
  try {
    payload = JSON.stringify(describeCredentialPublicKeys());
  } catch (err) {
    // An unreadable key must not take the login page down with it; the client
    // falls back to /auth/pubkey and the server will say why on submit.
    logger.error(`credential key injection failed: ${err instanceof Error ? err.message : String(err)}`);
    return html;
  }

  const escaped = payload.replace(/</g, "\\u003c");
  const block = `<script type="application/json" id="lc-cred-key">${escaped}</script>`;
  return Buffer.from(text.replace(CREDENTIAL_KEY_MARKER, block), "utf8");
}

function handleWebConsoleStatic(res: http.ServerResponse, req: http.IncomingMessage, parsedUrl: ParsedUrl): void {
  if (parsedUrl.pathname === "/web") {
    res.writeHead(302, { Location: "/web/" });
    res.end();
    return;
  }
  const webDistDir = resolveWebDistDir();
  const relative = parsedUrl.pathname.replace(/^\/web/, "") || "/";
  const requestedFile = relative === "/" ? path.join(webDistDir, "index.html") : path.join(webDistDir, relative.replace(/^\/+/, ""));
  const safeRoot = path.resolve(webDistDir);
  const safeTarget = path.resolve(requestedFile);
  if (safeTarget !== safeRoot && !safeTarget.startsWith(`${safeRoot}${path.sep}`)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  const sendShell = (): void => {
    const indexPath = path.join(webDistDir, "index.html");
    const sent = sendStaticAsset(req, res, indexPath, {
      contentType: "text/html; charset=utf-8",
      // `no-cache` rather than `no-store`: the shell carries no user data, and a
      // revalidated 304 saves the full document on every navigation.
      cacheControl: "no-cache",
      transform: injectCredentialKeys,
    });
    if (sent) return;
    res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>织机智造 Web 端尚未构建</h1><p>请在 web/ 目录运行 npm run build。</p>");
  };
  if (fs.existsSync(safeTarget) && fs.statSync(safeTarget).isFile()) {
    if (safeTarget.endsWith(".html")) {
      // Any HTML gets the credential-key injection, not just index.html.
      sendShell();
      return;
    }
    const sent = sendStaticAsset(req, res, safeTarget, {
      contentType: getMimeTypeFromFileName(safeTarget),
      cacheControl: cacheControlForWebAsset(relative),
    });
    if (sent) return;
  }
  sendShell();
}

/**
 * Client IP for throttling.
 *
 * `X-Forwarded-For` is only honoured when `LOOMCRAFT_TRUST_PROXY` is on: an
 * untrusted client can send any value, which would let an attacker rotate the
 * header and dodge the per-IP counter entirely.
 */
function getClientIp(req: http.IncomingMessage): string {
  return resolveClientIp({
    socketIp: req.socket.remoteAddress || "unknown",
    realIp: req.headers["x-real-ip"],
    forwardedFor: req.headers["x-forwarded-for"],
    trustProxy: isTrustProxyEnabled(),
  });
}

function handleLoginCaptchaConfig(res: http.ServerResponse): void {
  res.setHeader("Cache-Control", "no-store");
  const base = isLoginCaptchaRequired() ? describeSliderCaptcha() : { mode: "off" as const };
  // The login page needs both answers before it renders: whether a puzzle is
  // coming, and whether it is allowed to submit plaintext at all.
  sendJson(res, 200, {
    ...base,
    credential_encryption: isPlaintextLoginAllowed() ? "optional" : "required",
  });
}

/** Public halves of the credential keys. Safe to expose; `kid` is what makes rotation work. */
function handleAuthPubkey(res: http.ServerResponse): void {
  res.setHeader("Cache-Control", "no-store");
  sendJson(res, 200, describeCredentialPublicKeys());
}

/** Issue a signed `{image, token}` challenge, rate-limited per client. */
function handleLoginCaptchaChallenge(res: http.ServerResponse, req: http.IncomingMessage): void {
  if (getLoginCaptchaMode() === "off") {
    // Checked before the bucket so a disabled deployment spends no tokens.
    sendJson(res, 404, { error: "Captcha is disabled" });
    return;
  }

  const gate = takeIssueToken(`ip:${getClientIp(req)}`);
  if (!gate.ok) {
    const retryAfter = Math.max(1, Math.ceil(gate.retryAfterMs / 1000));
    res.setHeader("Retry-After", String(retryAfter));
    res.setHeader("Cache-Control", "no-store");
    sendJson(res, 429, {
      error: `请求过于频繁，请 ${retryAfter} 秒后再试`,
      code: "CAPTCHA_RATE_LIMITED",
      retry_after: retryAfter,
    });
    return;
  }

  res.setHeader("Cache-Control", "no-store");
  sendJson(res, 200, issueSliderChallenge());
}

function captchaFailureMessage(reason: string | undefined): string {
  if (reason === "expired") return "验证已过期，请重新验证";
  if (reason === "missing") return "请先完成人机验证";
  return "人机验证未通过，请重新验证";
}

interface LoginBody {
  username?: unknown;
  password?: unknown;
  captcha?: unknown;
  kid?: unknown;
  credential?: unknown;
}

/**
 * Ceiling on envelope openings per IP per minute.
 *
 * Each attempt costs one RSA-3072 private-key operation. That is cheap enough
 * for a human and expensive enough to matter: a loop of malformed envelopes
 * would otherwise buy an unauthenticated CPU amplifier. Distinct from the
 * captcha-issuance bucket, which bounds a different kind of work.
 */
const AUTH_ENVELOPE_PER_MINUTE = 120;

async function handleAuth(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  _ctx: RequestContext | null,
): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  // Refuse plaintext logins before doing any work. Loopback is exempt inside
  // the predicate, so local development is unaffected.
  if (isPlaintextLoginRejected(req)) {
    sendJson(res, 400, {
      error: "登录必须通过 HTTPS 进行，请使用 https:// 访问",
      code: "HTTPS_REQUIRED",
    });
    return;
  }

  const body = await parseBody<LoginBody>(req);

  let username: string;
  let password: string;

  if (body.credential !== undefined || body.kid !== undefined) {
    const decryptGate = takeIssueToken(`auth:${getClientIp(req)}`, Date.now(), AUTH_ENVELOPE_PER_MINUTE);
    if (!decryptGate.ok) {
      const retryAfter = Math.max(1, Math.ceil(decryptGate.retryAfterMs / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      sendJson(res, 429, {
        error: `请求过于频繁，请 ${retryAfter} 秒后再试`,
        code: "AUTH_RATE_LIMITED",
        retry_after: retryAfter,
      });
      return;
    }

    const opened = openCredentialEnvelope({ kid: body.kid, credential: body.credential });
    if (!opened.ok) {
      // Never fall through to the plaintext branch on failure: a bad envelope
      // would then become a downgrade switch.
      sendJson(res, 400, {
        error: envelopeFailureMessage(opened.reason),
        code: "CREDENTIAL_ENVELOPE_INVALID",
        reason: opened.reason,
      });
      return;
    }
    username = opened.username;
    password = opened.password;
  } else if (isPlaintextLoginAllowed()) {
    username = typeof body.username === "string" ? body.username.trim() : "";
    password = typeof body.password === "string" ? body.password : "";
  } else {
    sendJson(res, 400, {
      error: "当前连接无法加密登录凭证，请通过 HTTPS 访问",
      code: "ENCRYPTION_REQUIRED",
    });
    return;
  }

  if (!username || !password) {
    sendJson(res, 400, { error: "Missing username or password" });
    return;
  }

  // Throttle state is read before the credentials are touched, so a wrong
  // password learns nothing from it: a locked client gets exactly the 429 it
  // would get from an unlocked one that exhausted its budget.
  //
  // Keys are the client IP and the (IP, username) pair — deliberately NOT the
  // username alone. A bare username counter would let anyone lock a known
  // account out of the platform by sending a few bad passwords from anywhere.
  //
  // A lock stops further *guesses*, not a correct password: it is read here but
  // only enforced on failure, below. Answering 429 to everyone behind a quiet
  // office NAT turned five typo'd passwords into an outage for that whole
  // office, which is a cheaper denial of service than the stuffing this counter
  // exists to stop.
  const clientIp = getClientIp(req);
  const throttleKeys = [`ip:${clientIp}`, `pair:${clientIp}|${username.toLowerCase()}`];
  const gate = getLoginThrottle(throttleKeys);
  const replyThrottled = (retryAfterMs: number): void => {
    const retryAfter = Math.ceil(retryAfterMs / 1000);
    res.setHeader("Retry-After", String(retryAfter));
    sendJson(res, 429, {
      error: `登录失败次数过多，请 ${Math.ceil(retryAfter / 60)} 分钟后再试`,
      code: "LOGIN_THROTTLED",
      retry_after: retryAfter,
    });
  };

  // The challenge gates every login, then the password is checked. A wrong
  // challenge is not counted as a failed login: it is not a password guess, and
  // counting it would let anyone lock out a known username with garbage tickets.
  if (isLoginCaptchaRequired()) {
    const captcha = verifySliderCaptcha(body.captcha);
    if (!captcha.ok) {
      sendJson(res, 400, {
        error: captchaFailureMessage(captcha.reason),
        code: "CAPTCHA_FAILED",
        reason: captcha.reason,
      });
      return;
    }
  }

  const account = await authenticateUser(username, password);

  if (!account) {
    // Already locked: answer 429 without charging another failure, so a client
    // that keeps retrying cannot ratchet the window up to the 24h ceiling.
    if (gate.locked) {
      replyThrottled(gate.retryAfterMs);
      return;
    }
    const failure = recordLoginFailure(throttleKeys);
    if (failure.locked) {
      replyThrottled(failure.retryAfterMs);
      return;
    }
    sendJson(res, 401, {
      error: "Invalid username or password",
      code: "INVALID_CREDENTIALS",
    });
    return;
  }

  const active = await isUserActive(account.accountId);
  if (!active) {
    sendJson(res, 403, { error: "该账号已被禁用，请联系管理员" });
    return;
  }

  clearLoginFailures(throttleKeys);

  await platformDB.upsertUserProfile({
    accountId: account.accountId,
    username: account.username,
    avatarUrl: account.avatarUrl || "",
    lastLoginAt: Date.now(),
  });
  const profile = await getUserAuthProfile(account.accountId);

  const { token, expiresAt } = generateAuthToken(account.accountId, account.username);
  const downloadToken = generateDownloadToken(account.accountId);

  res.setHeader("Set-Cookie", buildAuthCookie(token, isTransportSecure(req)));

  sendJson(res, 200, {
    token,
    expires_at: expiresAt,
    account_id: account.accountId,
    username: account.username,
    nickname: profile?.nickname || account.username,
    avatar_url: account.avatarUrl || "",
    roles: profile?.roles || [],
    permissions: profile?.permissions || [],
    is_super_admin: Boolean(profile?.isSuperAdmin),
    download_token: downloadToken,
    download_token_expires_in: 3600,
  });
}

async function handleRefreshDownloadToken(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);
  const newToken = generateDownloadToken(authCtx.accountId);
  sendJson(res, 200, {
    download_token: newToken,
    expires_in: 3600,
  });
}

async function handleGetAgents(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  try {
    // Roster is served straight from `platform.db` (`managed_agents`).
    let cfg = getAgentConfig();

    const profile = await getUserAuthProfile(authCtx.accountId);
    if (!profile || profile.status !== "active") {
      sendJson(res, 403, { error: "Account is disabled or unavailable" });
      return;
    }

    // 确保当前账号至少拥有 1 个独立隔离的平台内置主助手
    await ensureBuiltInAgentForUser({
      accountId: authCtx.accountId,
      username: profile.username,
      nickname: profile.nickname,
    });

    // 重新读取配置与元数据（包含刚刚初始化的内置助手）
    cfg = getAgentConfig();

    const avatarConfig = loadAgentAvatarConfig();
    const typingStates = getAccountTypingStates(authCtx.accountId);
    const [metaList, users] = await Promise.all([
      platformDB.listAgentMetadata(),
      platformDB.listUserProfiles(),
    ]);
    const metaMap = new Map(metaList.map((m) => [m.agentId, m]));
    const ownerNameMap = new Map(users.map((u) => [u.accountId, u.nickname || u.username]));

    const configuredList = getConfiguredAgentsList(cfg);
    const agentsList = configuredList
      .map((agent: any, index: number) => ({ agent, index }))
      .filter(({ agent }: { agent: { id?: string } }) => {
        const id = agent.id || "";
        if (!id) return false;
        // 严格单租户归属隔离：工坊/对话只返回当前用户自己名下的独立工作空间智能体
        return canUserRunAgentWithProfile(profile, id, metaMap.get(id) || null);
      })
      .map(({ agent }: { agent: { id?: string; name?: string; description?: string; model?: unknown; default?: boolean } }) => {
        const id = agent.id || "";
        const meta = metaMap.get(id);
        const ownerAccountId = meta?.ownerAccountId || "";
        const isPlatformBuiltin = Boolean(meta?.isPlatformBuiltin);
        const isLocked = Boolean(meta?.isLocked);
        const isDefault = Boolean(agent.default) || isPlatformBuiltin;
        return {
          id,
          name: agent.name || id,
          description: meta?.description || agent.description || `Agent: ${id}`,
          category: meta?.category || (isPlatformBuiltin ? "平台内置" : "自定义智能体"),
          tags: meta?.tags || [],
          model: extractModelString(agent.model),
          visibility: meta?.visibility || "private",
          review_status: meta?.reviewStatus || "none",
          owner_account_id: ownerAccountId,
          owner_name: ownerNameMap.get(ownerAccountId) || profile.nickname || profile.username,
          is_default: isDefault,
          is_system: isPlatformBuiltin,
          is_platform_builtin: isPlatformBuiltin,
          is_locked: isLocked,
          source_agent_id: meta?.sourceAgentId || "",
          is_mine: true,
          is_featured: Boolean(meta?.isFeatured),
          in_studio: true,
          studio_group: isPlatformBuiltin ? "builtin" : (meta?.sourceAgentId ? "cloned" : "mine"),
          avatar_icon: meta?.avatarIcon || (isPlatformBuiltin ? "zap" : "bot"),
          avatar_color: meta?.avatarColor || "indigo",
          avatar: avatarConfig[id] || "",
          is_typing: Boolean(id && typingStates[id]),
        };
      })
      .sort((a: any, b: any) => {
        if (a.is_platform_builtin !== b.is_platform_builtin) return a.is_platform_builtin ? -1 : 1;
        if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-CN");
      });

    sendJson(res, 200, { agents: agentsList });
  } catch (err) {
    logger.error(`get_agents failed: ${err}`);
    sendJson(res, 500, { error: `Failed to get agents: ${err}` });
  }
}

// 加载智能体头像配置
function loadAgentAvatarConfig(): Record<string, string> {
  try {
    // 放在 <DATA_DIR> 状态目录下，与账号管理文件同一位置
    const configPath = path.join(resolveChatClawStateDir(), "agent-avatars.json");
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, "utf-8");
      return JSON.parse(content);
    }
  } catch (err) {
    logger.warn(`Failed to load agent avatar config: ${err}`);
  }
  return {};
}

async function handleGetMessages(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  const agentId = parsedUrl.searchParams.get("agent_id") || "nova";
  const sessionId = (parsedUrl.searchParams.get("session_id") || "").trim();
  const page = parseInt(parsedUrl.searchParams.get("page") || "1", 10);
  const pageSize = parseInt(parsedUrl.searchParams.get("page_size") || "20", 10);

  try {
    const result = await messageDB.queryMessages({
      accountId: authCtx.accountId,
      agentId,
      sessionId: sessionId || undefined,
      page,
      pageSize,
    });

    sendJson(res, 200, {
      data: result.data,
      total: result.total,
      page: result.page,
      page_size: result.pageSize,
      total_pages: result.totalPages,
    });
  } catch (err) {
    logger.error(`get_messages failed: ${err}`);
    sendJson(res, 500, { error: "Failed to get messages" });
  }
}

async function handleSyncMessages(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  const agentId = parsedUrl.searchParams.get("agent_id") || "nova";
  const since = parsedUrl.searchParams.get("since");
  const sinceTs = since ? parseInt(since, 10) : undefined;

  try {
    const messages = await messageDB.syncMessages({
      accountId: authCtx.accountId,
      agentId,
      since: sinceTs,
    });

    sendJson(res, 200, {
      agent_id: agentId,
      data: messages,
    });
  } catch (err) {
    logger.error(`sync_messages failed: ${err}`);
    sendJson(res, 500, { error: "Failed to sync messages" });
  }
}

async function handleClearMessages(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  if (req.method !== "DELETE") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const agentId = parsedUrl.searchParams.get("agent_id");
  const sessionId = (parsedUrl.searchParams.get("session_id") || "").trim();

  if( !agentId ) {
    sendJson(res, 500, { error: "Missing parameters" });
    return;
  }

  try {
    if (sessionId) {
      // Clear one conversation: transcript + its journal, then start the same
      // conversation from a clean context (keeps its id and archive state).
      await messageDB.deleteMessagesBySession(authCtx.accountId, agentId, sessionId);
      await getSessionStore().deleteSession(authCtx.accountId, agentId, sessionId);
      await getSessionStore().ensureSession(authCtx.accountId, agentId, sessionId);
      sendJson(res, 200, { agent_id: agentId, session_id: sessionId, cleared: true });
      return;
    }

    await messageDB.clearMessages(authCtx.accountId, agentId);

    // Reset the engine-side session (event-sourced JSONL archive + fresh window).
    await getAgentEngine().resetSession(authCtx.accountId, agentId);

    sendJson(res, 200, { agent_id: agentId, cleared: true });
  } catch (err) {
    logger.error(`clear_messages failed: ${err}`);
    sendJson(res, 500, { error: "Failed to clear messages" });
  }
}

async function handleDeleteMessage(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  requireAuth(ctx);

  if (req.method !== "DELETE") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const messageId = path.basename(parsedUrl.pathname);

  if (!messageId) {
    sendJson(res, 400, { error: "Missing message_id" });
    return;
  }

  try {
    await messageDB.deleteMessage(messageId);
    sendJson(res, 200, { message_id: messageId, deleted: true });
  } catch (err) {
    logger.error(`delete_message failed: ${err}`);
    sendJson(res, 500, { error: "Failed to delete message" });
  }
}

async function handleUpdateMessage(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  requireAuth(ctx);

  if (req.method !== "PATCH") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const messageId = path.basename(parsedUrl.pathname);
  const body = await parseBody<{ duration?: number }>(req);

  if (!messageId) {
    sendJson(res, 400, { error: "Missing message_id" });
    return;
  }

  try {
    const updates: messageDB.UpdateMessageParams = {};
    if (body.duration !== undefined) {
      updates.duration = body.duration;
    }
    await messageDB.updateMessage(messageId, updates);
    sendJson(res, 200, { message_id: messageId, updated: true });
  } catch (err) {
    logger.error(`update_message failed: ${err}`);
    sendJson(res, 500, { error: "Failed to update message" });
  }
}

async function handleMarkRead(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const body = await parseBody<{ message_id?: string; agent_id?: string }>(req);

  try {
    if (body.message_id) {
      await messageDB.markAsRead(body.message_id);
      sendJson(res, 200, { message_id: body.message_id, read: true });
    } else if (body.agent_id) {
      await messageDB.markAllAsRead(authCtx.accountId, body.agent_id);
      sendJson(res, 200, { agent_id: body.agent_id, all_read: true });
    } else {
      sendJson(res, 400, { error: "Missing message_id or agent_id" });
    }
  } catch (err) {
    logger.error(`mark_read failed: ${err}`);
    sendJson(res, 500, { error: "Failed to mark as read" });
  }
}

async function handleGetUnreadCount(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  const agentId = parsedUrl.searchParams.get("agent_id") || undefined;

  try {
    const count = await messageDB.getUnreadCount(authCtx.accountId, agentId || undefined);
    sendJson(res, 200, {
      agent_id: agentId || null,
      count,
    });
  } catch (err) {
    logger.error(`get_unread_count failed: ${err}`);
    sendJson(res, 500, { error: "Failed to get unread count" });
  }
}

async function handleGetFiles(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  const agentId = parsedUrl.searchParams.get("agent_id") || undefined;
  const contentType = parsedUrl.searchParams.get("content_type") || undefined;
  const page = parseInt(parsedUrl.searchParams.get("page") || "1", 10);
  const pageSize = parseInt(parsedUrl.searchParams.get("page_size") || "20", 10);

  try {
    const result = await filesDB.queryFiles({
      accountId: authCtx.accountId,
      agentId,
      contentType,
      page,
      pageSize,
    });

    sendJson(res, 200, {
      data: result.data,
      total: result.total,
      page: result.page,
      page_size: result.pageSize,
      total_pages: result.totalPages,
    });
  } catch (err) {
    logger.error(`get_files failed: ${err}`);
    sendJson(res, 500, { error: "Failed to get files" });
  }
}

async function handleDeleteFile(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  if (req.method !== "DELETE") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const fileId = path.basename(parsedUrl.pathname);

  if (!fileId) {
    sendJson(res, 400, { error: "Missing file_id" });
    return;
  }

  try {
    // Get file record to check ownership
    const fileRecord = await filesDB.getFileRecordByFileId(fileId);
    if (!fileRecord) {
      sendJson(res, 404, { error: "File not found" });
      return;
    }
    if (fileRecord.accountId !== authCtx.accountId) {
      sendJson(res, 403, { error: "Not authorized" });
      return;
    }

    // 直接删除本地文件和记录，不管消息是否引用
    fileStorage.deleteLocalFile(fileId, fileRecord.accountId);
    await filesDB.deleteFileRecordByFileId(fileId);
    await platformDB.deleteFileShareByFileId(fileId);

    sendJson(res, 200, { file_id: fileId, deleted: true });
  } catch (err) {
    logger.error(`delete_file failed: ${err}`);
    sendJson(res, 500, { error: "Failed to delete file" });
  }
}

async function handleBatchDeleteFiles(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const body = await parseBody<{ file_ids?: unknown }>(req);

  if (!Array.isArray(body.file_ids)) {
    sendJson(res, 400, { error: "file_ids must be an array" });
    return;
  }

  const fileIds = body.file_ids
    .filter((fileId): fileId is string => typeof fileId === "string" && fileId.trim().length > 0)
    .map((fileId) => fileId.trim());

  if (!fileIds.length) {
    sendJson(res, 400, { error: "file_ids cannot be empty" });
    return;
  }

  const deleted: string[] = [];
  const failed: Array<{ file_id: string; error: string }> = [];

  for (const fileId of Array.from(new Set(fileIds))) {
    try {
      const fileRecord = await filesDB.getFileRecordByFileId(fileId);
      if (!fileRecord) {
        failed.push({ file_id: fileId, error: "File not found" });
        continue;
      }
      if (fileRecord.accountId !== authCtx.accountId) {
        failed.push({ file_id: fileId, error: "Not authorized" });
        continue;
      }

      fileStorage.deleteLocalFile(fileId, fileRecord.accountId);
      await filesDB.deleteFileRecordByFileId(fileId);
      deleted.push(fileId);
    } catch (err) {
      logger.error(`batch_delete_file failed for ${fileId}: ${err}`);
      failed.push({ file_id: fileId, error: "Failed to delete file" });
    }
  }

  sendJson(res, 200, { deleted, failed });
}

async function handleUploadFile(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  interface UploadBody {
    file_name?: string;
    content_type?: string;
    data?: string; // base64 encoded file content
    agent_id?: string;
  }

  const body = await parseBody<UploadBody>(req, UPLOAD_BODY_LIMIT);

  if (!body.data) {
    sendJson(res, 400, { error: "Missing file data (base64)" });
    return;
  }

  if (!body.file_name) {
    sendJson(res, 400, { error: "Missing file_name" });
    return;
  }

  try {
    // 解码 base64 文件内容
    const fileBuffer = Buffer.from(body.data, 'base64');
    const contentType = body.content_type || 'application/octet-stream';

    // 保存文件到本地存储
    const finalFileName = await filesDB.resolveAvailableFileName(authCtx.accountId, body.file_name);
    const fileInfo = await fileStorage.saveFile(
      fileBuffer,
      authCtx.accountId,
      finalFileName,
      contentType
    );

    // 创建文件记录
    await filesDB.createFileRecord({
      fileId: fileInfo.id,
      fileUrl: fileInfo.fileUrl,
      coverUrl: fileInfo.coverUrl,
      fileName: fileInfo.fileName,
      fileSize: fileInfo.fileSize,
      contentType: fileInfo.contentType,
      accountId: authCtx.accountId,
      agentId: body.agent_id,
    });

    sendJson(res, 200, {
      id: fileInfo.id,
      file_name: fileInfo.fileName,
      file_url: fileInfo.fileUrl,
      cover_url: fileInfo.coverUrl,
      file_size: fileInfo.fileSize,
      content_type: fileInfo.contentType,
      created_at: fileInfo.createdAt,
    });
  } catch (err) {
    logger.error(`upload_file failed: ${err}`);
    sendJson(res, 500, { error: "Failed to upload file" });
  }
}

async function handleDownloadFile(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  parsedUrl: ParsedUrl,
  _ctx: RequestContext | null,
): Promise<void> {
  const isHead = req.method === "HEAD";
  if (req.method !== "GET" && !isHead) {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const pathname = parsedUrl.pathname!;

  // 公开文件下载：/files/download/public/fileId
  if (pathname.startsWith('/files/download/public/')) {
    const fileId = decodeURIComponent(pathname.replace('/files/download/public/', ''));
    if (!fileId) {
      sendJson(res, 400, { error: "Missing file_id" });
      return;
    }

    try {
      const fileBuffer = fileStorage.readPublicFile(fileId);
      if (!fileBuffer) {
        sendJson(res, 404, { error: "File not found" });
        return;
      }

      const fileSize = fileBuffer.length;
      const range = req.headers.range;
      const contentType = fileStorage.getContentTypeFromFileId(fileId);
      const fileName = fileStorage.getFileNameFromFileId(fileId);

      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(fileName)}"`);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "public, max-age=31536000");
      res.setHeader("X-Content-Type-Options", "nosniff");

      if (range) {
        const parts = range.replace(/bytes=/, "").split("-");
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunkSize = end - start + 1;

        res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
        res.setHeader("Content-Length", chunkSize);
        res.writeHead(206);
        res.end(isHead ? undefined : fileBuffer.slice(start, end + 1));
      } else {
        res.setHeader("Content-Length", fileSize);
        res.writeHead(200);
        res.end(isHead ? undefined : fileBuffer);
      }
    } catch (err) {
      logger.error(`download_public_file failed: ${err}`);
      sendJson(res, 500, { error: "Failed to download file" });
    }
    return;
  }

  // 受保护文件下载：/files/download/accountId/fileId
  const pathParts = pathname.replace('/files/download/', '').split('/');
  const accountId = decodeURIComponent(pathParts[0]);
  const fileId = decodeURIComponent(pathParts[1]);

  if (!fileId || !accountId) {
    sendJson(res, 400, { error: "Missing file_id or account_id" });
    return;
  }

  // 验证下载 Token 或已认证的所有者会话
  const token = parsedUrl.searchParams.get("token");
  const hasDownloadToken = Boolean(token && verifyDownloadToken(token, accountId));
  const isOwnerSession = Boolean(_ctx && _ctx.accountId === accountId);
  if (!hasDownloadToken && !isOwnerSession) {
    sendJson(res, 401, { error: "Invalid or expired download token" });
    return;
  }

  try {
    // 直接读取本地文件，不再查询数据库
    const fileBuffer = fileStorage.readFile(fileId, accountId);
    if (!fileBuffer) {
      sendJson(res, 404, { error: "File not found" });
      return;
    }

    const fileSize = fileBuffer.length;
    const range = req.headers.range;

    // 根据文件扩展名推断正确的 MIME 类型
    const contentType = fileStorage.getContentTypeFromFileId(fileId);
    const fileName = fileStorage.getFileNameFromFileId(fileId);

    // 通用响应头
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(fileName)}"`);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "public, max-age=31536000");
    res.setHeader("X-Content-Type-Options", "nosniff");

    // 支持 Range 请求
    if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const chunkSize = end - start + 1;

      res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
      res.setHeader("Content-Length", chunkSize);
      res.writeHead(206);
      res.end(isHead ? undefined : fileBuffer.slice(start, end + 1));
    } else {
      res.setHeader("Content-Length", fileSize);
      res.writeHead(200);
      res.end(isHead ? undefined : fileBuffer);
    }
  } catch (err) {
    logger.error(`download_file failed: ${err}`);
    sendJson(res, 500, { error: "Failed to download file" });
  }
}

async function handleUpdateAvatar(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  const body = await parseBody<{ avatar_url: string }>(req);

  if (!body.avatar_url) {
    sendJson(res, 400, { error: "Missing avatar_url" });
    return;
  }

  try {
    const updated = updateChatClawAccountAvatar(authCtx.accountId, body.avatar_url);
    if (!updated) {
      sendJson(res, 404, { error: "Account not found" });
      return;
    }
    sendJson(res, 200, { avatar_url: body.avatar_url, updated: true });
  } catch (err) {
    logger.error(`update_avatar failed: ${err}`);
    sendJson(res, 500, { error: "Failed to update avatar" });
  }
}

async function handleGetUserInfo(
  res: http.ServerResponse,
  _req: http.IncomingMessage,
  ctx: RequestContext | null,
): Promise<void> {
  const authCtx = requireAuth(ctx);

  const account = loadChatClawAccount(authCtx.accountId);
  if (!account) {
    sendJson(res, 404, { error: "Account not found" });
    return;
  }

  sendJson(res, 200, {
    account_id: account.accountId,
    username: account.username,
    avatar_url: account.avatarUrl || "",
  });
}

// ============ Server Lifecycle ============

let serverInstance: http.Server | null = null;

export function getHttpServerPort(): number | null {
  if (!serverInstance) return null;
  const addr = serverInstance.address();
  if (!addr || typeof addr === "string") return null;
  return addr.port;
}

export async function stopHttpServer(): Promise<void> {
  if (serverInstance) {
    await new Promise<void>((resolve) => {
      serverInstance!.close(() => resolve());
    });
    serverInstance = null;
  }
}
