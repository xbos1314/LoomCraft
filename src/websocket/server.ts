import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import type http from "node:http";
import path from "node:path";
import type net from "node:net";

import { logger } from "../util/logger.js";
import { getAgentEngine } from "../engine/runtime-registry.js";
import { getInboxManager } from "../engine/loop/inbox-manager.js";
import { getAgentConfig, getConfiguredAgentsList } from "../agent/agent-config-store.js";
import { verifyTokenGetAccount } from "../auth/token.js";
import { canAccountAccessAgent } from "../auth/accounts.js";
import { canUserAccessAgentWithRbac, canUserUseModelWithProfile, getUserAuthProfile } from "../auth/rbac.js";
import { downloadAndSaveFile } from "../media/download.js";
import { uploadFile, deleteFile } from "../media/upload.js";
import * as fileStorage from "../media/fileStorage.js";
import * as messageDB from "../db/message.js";
import { updateTypingState } from "../typing/state.js";
import { resolveSession, SessionError } from "../session/session-service.js";
import { noteSessionActivity } from "../session/session-activity.js";
import { agentActivityPublisher, publishAgentActivity, withAgentActivityReplyOptions } from "../agent/activity-publisher.js";
import { deliverOutboundMessage } from "../agent/outbound-delivery.js";
import { createTraceBroadcaster } from "../agent/trace-broadcaster.js";
import type { DeliveredMessage, SteerMessage, TurnMedia } from "../engine/types.js";

interface WsServerOptions {
  server: http.Server;
  maxConnections: number;
  heartbeatInterval: number;
  path?: string;
  log?: (...args: unknown[]) => void;
}

interface ConnectedClient {
  ws: WebSocket;
  accountId: string;
  connectedAt: string;
}

export let wss: WebSocketServer | null = null;
export let wssClosed = false;
export const clients = new Map<string, ConnectedClient>();
const authenticatedSocketAccounts = new WeakMap<WebSocket, { accountId: string }>();
let unsubscribeAgentActivity: (() => void) | null = null;
let unsubscribeQueueChange: (() => void) | null = null;
let upgradeServer: http.Server | null = null;
let upgradePath = "/ws";
let maxWsConnections = 100;

// ============ Server Start/Stop ============

export async function startChatClawWsServer(options: WsServerOptions): Promise<void> {
  const { log } = options;
  upgradeServer = options.server;
  upgradePath = options.path ?? "/ws";
  maxWsConnections = options.maxConnections;
  unsubscribeAgentActivity?.();
  unsubscribeAgentActivity = agentActivityPublisher.subscribe((accountId, payload) => {
    sendToClientByAccountId(accountId, { ...payload });
  });
  unsubscribeQueueChange?.();
  unsubscribeQueueChange = getInboxManager().onQueueChange((snapshot) => {
    sendToClientByAccountId(snapshot.accountId, {
      type: "session_queue_updated",
      agent_id: snapshot.agentId,
      session_id: snapshot.sessionId,
      running: snapshot.running,
      paused: snapshot.paused,
      queued: snapshot.queued,
      pending_steers: snapshot.pendingSteers,
    });
  });

  wss = new WebSocketServer({
    noServer: true,
  });

  upgradeServer.on("upgrade", handleUpgrade);

  wss.on("connection", (ws: WebSocket) => {
    const clientId = randomUUID();
    const account = authenticatedSocketAccounts.get(ws);
    if (!account) {
      logger.warn(`Rejected unauthenticated WebSocket connection: ${clientId}`);
      ws.close();
      return;
    }

    clients.set(clientId, { ws, accountId: account.accountId, connectedAt: new Date().toISOString() });
    logger.info(`Client connected: ${clientId}, accountId=${account.accountId}`);
    send(ws, { type: "agent_activity_overview_snapshot", activities: agentActivityPublisher.overview(account.accountId) });
    let isAlive = true;

    const heartbeatTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!isAlive) {
        logger.warn(`Client heartbeat timed out: ${clientId}`);
        cleanupClient(clientId, heartbeatTimer);
        ws.terminate();
        return;
      }
      isAlive = false;
      ws.ping();
    }, options.heartbeatInterval);

    ws.on("pong", () => {
      isAlive = true;
    });

    ws.on("message", async (data: Buffer) => {
      isAlive = true;
      try {
        const json = JSON.parse(data.toString());
        await handleClientMessage(clientId, ws, json);
      } catch (err) {
        logger.error(`Failed to parse message: ${err}`);
        send(ws, { type: "error", error: "Invalid JSON" });
      }
    });

    ws.on("close", () => {
      authenticatedSocketAccounts.delete(ws);
      cleanupClient(clientId, heartbeatTimer);
      logger.info(`Client disconnected: ${clientId}`);
    });

    ws.on("error", (err: Error) => {
      authenticatedSocketAccounts.delete(ws);
      logger.error(`WebSocket error: ${err.message}`);
      cleanupClient(clientId, heartbeatTimer);
    });
  });

  wss.on("error", (err: Error) => {
    logger.error(`WebSocketServer error: ${err.message}`);
  });

  log?.(`ChatClaw WebSocket server attached on path ${upgradePath}`);
}

/** Echoed back on the 101 response; the WebSocket spec requires the server to
 *  pick one of the offered subprotocols, so a marker has to be present. */
const WS_SUBPROTOCOL = "lc.v1";
const WS_TOKEN_PREFIX = "lc.token.";

/**
 * Read the auth token from the handshake.
 *
 * Browsers cannot set custom headers on a WebSocket handshake, which is why the
 * token used to ride in the query string — but that puts a valid session
 * credential into every access log, `Referer`, and proxy trace. The subprotocol
 * list is the only browser-reachable header that can carry it.
 *
 * The query string stays supported so a deploy does not drop sessions whose page
 * was loaded from the previous bundle, but it is logged as deprecated.
 */
export function extractWsToken(
  req: http.IncomingMessage,
  url: URL,
): { token: string | null; viaQuery: boolean } {
  const header = req.headers["sec-websocket-protocol"];
  const protocols = (typeof header === "string" ? header : "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  for (const protocol of protocols) {
    if (protocol.startsWith(WS_TOKEN_PREFIX)) {
      const token = protocol.slice(WS_TOKEN_PREFIX.length);
      if (token) return { token, viaQuery: false };
    }
  }
  const queryToken = url.searchParams.get("token");
  return { token: queryToken, viaQuery: queryToken !== null };
}

function handleUpgrade(req: http.IncomingMessage, socket: net.Socket, head: Buffer): void {
  if (!wss) {
    rejectUpgrade(socket, 503, "Service Unavailable");
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");
  if (url.pathname !== upgradePath) {
    socket.destroy();
    return;
  }

  const { token, viaQuery } = extractWsToken(req, url);
  if (!token) {
    rejectUpgrade(socket, 401, "Missing token");
    return;
  }
  if (viaQuery) {
    logger.warn(
      "ws: token supplied in the query string is deprecated (it leaks into access logs); " +
        "the client should send it via Sec-WebSocket-Protocol as lc.token.<jwt>",
    );
  }

  const accountInfo = verifyTokenGetAccount(token);
  if (!accountInfo) {
    rejectUpgrade(socket, 401, "Invalid or expired token");
    return;
  }

  if (clients.size >= maxWsConnections) {
    rejectUpgrade(socket, 503, "Too many connections");
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    authenticatedSocketAccounts.set(ws, { accountId: accountInfo.accountId });
    wss?.emit("connection", ws, req);
  });
}

function rejectUpgrade(socket: net.Socket, statusCode: number, message: string): void {
  socket.write(
    `HTTP/1.1 ${statusCode} ${message}\r\n` +
      "Connection: close\r\n" +
      "Content-Type: text/plain; charset=utf-8\r\n" +
      `Content-Length: ${Buffer.byteLength(message)}\r\n` +
      "\r\n" +
      message
  );
  socket.destroy();
}

function cleanupClient(clientId: string, heartbeatTimer: NodeJS.Timeout): void {
  clearInterval(heartbeatTimer);
  clients.delete(clientId);
}

export async function stopChatClawWsServer(): Promise<void> {
  return new Promise((resolve) => {
    unsubscribeAgentActivity?.();
    unsubscribeAgentActivity = null;
    unsubscribeQueueChange?.();
    unsubscribeQueueChange = null;
    for (const [clientId, client] of clients) {
      client.ws.close();
      clients.delete(clientId);
    }
    if (upgradeServer) {
      upgradeServer.off("upgrade", handleUpgrade);
      upgradeServer = null;
    }
    if (wss) {
      wss.close(() => {
        wss = null;
        wssClosed = true;
        resolve();
      });
    } else {
      resolve();
    }
  });
}

function send(ws: WebSocket, msg: object): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function resolveInboundMediaType(params: {
  messageType?: string;
  fileName?: string;
  contentType?: string;
}): string {
  if (params.messageType === "send_image") {
    return "image";
  }

  if (params.messageType === "send_audio") {
    return "audio";
  }

  if (params.messageType === "send_video") {
    return "video";
  }

  if (params.messageType === "send_voice") {
    return "voice";
  }

  const mime = String(params.contentType || "").toLowerCase();
  const lower = String(params.fileName || "").toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|svg)$/.test(lower)) {
    return "image";
  }
  if (mime.startsWith("video/") || /\.(mp4|mov|webm|mkv)$/.test(lower)) {
    return "video";
  }
  if (mime.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|aac)$/.test(lower)) {
    return "audio";
  }
  return "file";
}

// ============ Message Handlers ============

async function handleClientMessage(clientId: string, ws: WebSocket, msg: Record<string, unknown>): Promise<void> {
  const type = msg.type as string;

  switch (type) {
    case "send_text": {
      const client = clients.get(clientId);
      if (!client) {
        send(ws, { type: "error", error: "Not authenticated" });
        return;
      }
      const text = typeof msg.text === "string" ? msg.text.trim() : "";
      const rawAttachments = Array.isArray(msg.attachments)
        ? (msg.attachments as Array<{
            file_id?: string;
            file_url?: string;
            cover_url?: string;
            file_name?: string;
            file_size?: number;
            content_type?: string;
          }>).filter((a) => a && typeof a.file_url === "string" && a.file_url.trim().length > 0)
        : [];
      if (!text && rawAttachments.length === 0) {
        send(ws, { type: "error", error: "Missing text or attachments" });
        return;
      }
      const agentId = (msg.agent_id as string) || CHATCLAW_AGENT_ID;
      const requestId = (msg.request_id as string) || String(Date.now());
      const model = (msg.model as string) || "";
      // `thinking_level` / `thinking_effort` are intentionally ignored: the
      // level comes from the model (or platform) configuration so that every
      // turn of the same model reasons at the same depth.
      if (!(await canUserAccessAgentWithRbac(client.accountId, agentId))) {
        send(ws, { type: "error", error: "Agent not allowed", request_id: requestId });
        return;
      }

      let effectiveModel = model;
      const profile = await getUserAuthProfile(client.accountId);
      if (effectiveModel && !canUserUseModelWithProfile(profile, effectiveModel)) {
        send(ws, { type: "error", error: `当前角色无权使用模型「${effectiveModel}」`, request_id: requestId });
        return;
      }
      if (!effectiveModel && profile && !profile.isSuperAdmin && profile.allowedModels.length > 0) {
        // Ensure restricted roles don't implicitly invoke a disallowed agent default model
        const runtimeCfg: any = getAgentConfig();
        const agentEntry = getConfiguredAgentsList(runtimeCfg).find((a) => a?.id === agentId) || null;
        const rawAgentModel =
          typeof agentEntry?.model === "string"
            ? agentEntry.model
            : typeof (agentEntry?.model as any)?.primary === "string"
              ? (agentEntry?.model as any).primary
              : typeof runtimeCfg?.agents?.defaults?.model === "string"
                ? runtimeCfg.agents.defaults.model
                : String((runtimeCfg?.agents?.defaults?.model as any)?.primary || "");
        if (!rawAgentModel || !canUserUseModelWithProfile(profile, rawAgentModel)) {
          effectiveModel = profile.allowedModels[0];
        }
      }

      // Resolved after every cheap rejection check: a draft send ("__new__") mints
      // a real conversation here, and a refused send must not leave an empty one.
      let sessionId = "";
      try {
        sessionId = (await resolveSession({
          accountId: client.accountId,
          agentId,
          requested: typeof msg.session_id === "string" ? msg.session_id : "",
        })).id;
      } catch (err) {
        const message = err instanceof SessionError ? err.message : "会话不可用";
        send(ws, { type: "error", error: message, request_id: requestId, code: err instanceof SessionError ? err.code : undefined });
        return;
      }

      const resolvedAttachments: Array<{
        type: string;
        fileId?: string;
        fileName: string;
        filePath: string;
        fileUrl: string;
        coverUrl?: string;
        fileSize: number;
        contentType: string;
      }> = [];

      try {
        for (const att of rawAttachments) {
          const fileUrl = String(att.file_url || "").trim();
          const coverUrl = typeof att.cover_url === "string" && att.cover_url.trim() ? att.cover_url.trim() : undefined;
          const fileIdFromReq = typeof att.file_id === "string" && att.file_id.trim() ? att.file_id.trim() : undefined;
          const fileName = String(att.file_name || path.basename(fileUrl) || "file").trim();
          const fileSize = Number(att.file_size || 0);
          let filePath = "";
          let resolvedFileId = fileIdFromReq;
          if (fileUrl.startsWith("/files/download/")) {
            const parts = fileUrl.replace("/files/download/", "").split("/");
            const fileId = parts.pop();
            const accountId = parts.join("/");
            if (!fileId || !accountId || accountId !== client.accountId) {
              throw new Error(`Invalid or unauthorized file URL: ${fileName}`);
            }
            resolvedFileId = resolvedFileId || fileId;
            filePath = fileStorage.getFilePath(fileId, accountId);
          } else {
            filePath = await downloadAndSaveFile(fileUrl, client.accountId);
          }
          const contentType = String(att.content_type || "").trim() || getMimeTypeFromExt(fileName);
          const mediaType = resolveInboundMediaType({ fileName, contentType });
          resolvedAttachments.push({
            type: mediaType,
            fileId: resolvedFileId,
            fileName,
            filePath,
            fileUrl,
            coverUrl,
            fileSize,
            contentType,
          });
        }
      } catch (err) {
        logger.error(`Failed to resolve attachments: ${err}`);
        sendToClientByAccountId(client.accountId, {
          type: "error",
          error: err instanceof Error ? err.message : "Failed to process attachments",
          request_id: requestId,
        });
        return;
      }

      const primaryAtt = resolvedAttachments[0];
      const storedContentType =
        resolvedAttachments.length === 1 && !text ? primaryAtt.type : "text";
      const attachmentTags = resolvedAttachments.map((a) => `[附件: ${a.fileName}]`).join(" ");
      const storedContent =
        resolvedAttachments.length === 1 && !text
          ? `[${primaryAtt.type}: ${primaryAtt.fileName}]`
          : [attachmentTags, text].filter(Boolean).join("\n");

      const agentPromptText =
        resolvedAttachments.length > 0
          ? (() => {
              const list = resolvedAttachments
                .map((a, idx) => `${idx + 1}. ${a.fileName} (类型: ${a.type}, 本地路径: ${a.filePath})`)
                .join("\n");
              return text
                ? `${text}\n\n[随消息附带文件]\n${list}`
                : `[用户发送了文件]\n${list}`;
            })()
          : text;

      const deliveryModeRaw = typeof msg.delivery_mode === "string" ? msg.delivery_mode.trim().toLowerCase() : "auto";
      const deliveryMode: "auto" | "queue" | "steer" =
        deliveryModeRaw === "steer" || deliveryModeRaw === "queue" ? deliveryModeRaw : "auto";
      const inbox = getInboxManager();
      const sessionBusy = inbox.isBusy(client.accountId, agentId, sessionId);
      const queueSnap = inbox.getQueueSnapshot(client.accountId, agentId, sessionId);
      const hasBacklog = queueSnap.queued.length > 0 || queueSnap.paused;
      const messageAttachments: messageDB.MessageAttachment[] = resolvedAttachments.map((a) => ({
        type: a.type,
        fileId: a.fileId,
        fileUrl: a.fileUrl,
        coverUrl: a.coverUrl,
        fileName: a.fileName,
        fileSize: a.fileSize,
        contentType: a.contentType,
      }));
      const mediaPayload = primaryAtt
        ? {
            type: primaryAtt.type,
            fileName: primaryAtt.fileName,
            filePath: primaryAtt.filePath,
            contentType: primaryAtt.contentType,
            extraMedia: resolvedAttachments.slice(1).map((a) => ({
              type: a.type,
              filePath: a.filePath,
              fileName: a.fileName,
              contentType: a.contentType,
            })),
          }
        : undefined;
      const resolvedTurnMedia: TurnMedia[] | undefined =
        resolvedAttachments.length > 0
          ? resolvedAttachments.map((a) => ({
              type: a.type as TurnMedia["type"],
              fileName: a.fileName,
              filePath: a.filePath,
              mimeType: a.contentType || getMimeTypeFromExt(a.fileName),
            }))
          : undefined;

      // 1) Explicit mid-turn steering while an active turn is running
      if (deliveryMode === "steer" && sessionBusy) {
        const steer = inbox.pushSteer(client.accountId, agentId, sessionId, {
          requestId,
          text: agentPromptText,
          displayText: storedContent,
          media: resolvedTurnMedia,
          attachments: messageAttachments.length > 0 ? messageAttachments : undefined,
        });
        if (steer) {
          sendToClientByAccountId(client.accountId, {
            type: "session_resolved",
            agent_id: agentId,
            session_id: sessionId,
            request_id: requestId,
          });
          sendToClientByAccountId(client.accountId, {
            type: "steer_queued",
            steer_id: steer.id,
            request_id: requestId,
            agent_id: agentId,
            session_id: sessionId,
            display_text: storedContent,
          });
          break;
        }
      }

      // 2) Follow-up queue when busy (or when a paused/non-empty queue already exists)
      if ((deliveryMode === "queue" || deliveryMode === "auto") && (sessionBusy || hasBacklog)) {
        const queuedItem = inbox.enqueueTurn(client.accountId, agentId, sessionId, {
          requestId,
          text: agentPromptText,
          displayText: storedContent,
          attachmentCount: resolvedAttachments.length,
          media: resolvedTurnMedia,
          attachments: messageAttachments.length > 0 ? messageAttachments : undefined,
          model: effectiveModel,
          run: async (item) => {
            const runText = item.text;
            const runDisplay = item.displayText || runText;
            const savedQueuedMsg = await messageDB.createMessage({
              accountId: client.accountId,
              agentId,
              sessionId,
              direction: "inbound",
              contentType: storedContentType,
              content: runDisplay,
              fileUrl: primaryAtt?.fileUrl,
              coverUrl: primaryAtt?.coverUrl,
              fileName: primaryAtt?.fileName,
              fileSize: primaryAtt?.fileSize,
              fileId: primaryAtt?.fileId,
              attachments: messageAttachments.length > 0 ? messageAttachments : undefined,
              requestId: item.requestId,
            });
            await noteSessionActivity({ sessionId, direction: "inbound", content: runDisplay });
            sendToClientByAccountId(client.accountId, {
              type: "queue_item_started",
              queue_id: item.id,
              request_id: item.requestId,
              message_id: savedQueuedMsg.id,
              agent_id: agentId,
              session_id: sessionId,
            });
            sendToClientByAccountId(client.accountId, {
              type: "message",
              id: savedQueuedMsg.id,
              request_id: item.requestId,
              agent_id: agentId,
              session_id: sessionId,
              direction: "inbound",
              contentType: storedContentType,
              content: runDisplay,
              fileUrl: primaryAtt?.fileUrl,
              coverUrl: primaryAtt?.coverUrl,
              fileName: primaryAtt?.fileName,
              fileSize: primaryAtt?.fileSize,
              fileId: primaryAtt?.fileId,
              attachments: messageAttachments.length > 0 ? messageAttachments : undefined,
              timestamp: savedQueuedMsg.createdAt,
            });
            try {
              await dispatchToAgent(
                clientId,
                client.accountId,
                runText,
                item.requestId,
                agentId,
                mediaPayload,
                { model: effectiveModel, sessionId },
              );
            } catch (err) {
              logger.error(`Failed to dispatch queued text: ${err}`);
              sendToClientByAccountId(client.accountId, {
                type: "error",
                error: err instanceof Error ? err.message : "Failed to dispatch queued message",
                request_id: item.requestId,
              });
            }
          },
        });
        sendToClientByAccountId(client.accountId, {
          type: "session_resolved",
          agent_id: agentId,
          session_id: sessionId,
          request_id: requestId,
        });
        sendToClientByAccountId(client.accountId, {
          type: "message_queued",
          queue_id: queuedItem.id,
          request_id: requestId,
          agent_id: agentId,
          session_id: sessionId,
          display_text: storedContent,
        });
        break;
      }

      // 3) Idle fast path: persist and run immediately
      const savedMsg = await messageDB.createMessage({
        accountId: client.accountId,
        agentId,
        sessionId,
        direction: 'inbound',
        contentType: storedContentType,
        content: storedContent,
        fileUrl: primaryAtt?.fileUrl,
        coverUrl: primaryAtt?.coverUrl,
        fileName: primaryAtt?.fileName,
        fileSize: primaryAtt?.fileSize,
        fileId: primaryAtt?.fileId,
        attachments: messageAttachments.length > 0 ? messageAttachments : undefined,
        requestId,
      });

      await noteSessionActivity({ sessionId, direction: 'inbound', content: storedContent });
      sendToClientByAccountId(client.accountId, {
        type: "session_resolved",
        agent_id: agentId,
        session_id: sessionId,
        request_id: requestId,
      });
      sendToClientByAccountId(client.accountId, {
        type: "message_sent",
        request_id: requestId,
        message_id: savedMsg.id,
        agent_id: agentId,
        session_id: sessionId,
      });

      try {
        await dispatchToAgent(
          clientId,
          client.accountId,
          agentPromptText,
          requestId,
          agentId,
          mediaPayload,
          { model: effectiveModel, sessionId },
        );
      } catch (err) {
        logger.error(`Failed to dispatch text: ${err}`);
        sendToClientByAccountId(client.accountId, { type: "error", error: err instanceof Error ? err.message : "Failed to dispatch message", request_id: requestId });
      }
      break;
    }

    case "steer_agent": {
      const client = clients.get(clientId);
      if (!client) {
        send(ws, { type: "error", error: "Not authenticated" });
        return;
      }
      await handleClientMessage(clientId, ws, { ...msg, type: "send_text", delivery_mode: "steer" });
      break;
    }

    case "queue_cancel":
    case "queue_update":
    case "queue_promote_steer":
    case "queue_resume":
    case "queue_clear": {
      const client = clients.get(clientId);
      if (!client) {
        send(ws, { type: "error", error: "Not authenticated" });
        return;
      }
      const agentId = (msg.agent_id as string) || CHATCLAW_AGENT_ID;
      const sessionId = typeof msg.session_id === "string" ? msg.session_id.trim() : "";
      const queueId = typeof msg.queue_id === "string" ? msg.queue_id.trim() : "";
      const requestId = (msg.request_id as string) || String(Date.now());
      if (!(await canAccountAccessAgent(client.accountId, agentId))) {
        send(ws, { type: "error", error: "Agent not allowed", request_id: requestId });
        return;
      }
      if (!sessionId) {
        send(ws, { type: "error", error: "Missing session_id", request_id: requestId });
        return;
      }
      const inbox = getInboxManager();
      if (type === "queue_cancel") {
        const ok = queueId ? inbox.cancelQueued(client.accountId, agentId, sessionId, queueId) : false;
        send(ws, { type: "queue_action_result", action: type, ok, queue_id: queueId, request_id: requestId });
      } else if (type === "queue_update") {
        const nextText = typeof msg.text === "string" ? msg.text.trim() : "";
        const updated = queueId && nextText ? inbox.updateQueued(client.accountId, agentId, sessionId, queueId, nextText, nextText) : null;
        send(ws, { type: "queue_action_result", action: type, ok: Boolean(updated), item: updated, request_id: requestId });
      } else if (type === "queue_promote_steer") {
        const promoted = queueId ? inbox.promoteQueuedToSteer(client.accountId, agentId, sessionId, queueId) : null;
        send(ws, {
          type: "queue_action_result",
          action: type,
          ok: Boolean(promoted),
          mode: promoted?.mode,
          steer_id: promoted?.mode === "steer" ? promoted.steer.id : undefined,
          queue_id: queueId,
          request_id: requestId,
        });
      } else if (type === "queue_resume") {
        const ok = inbox.resumeQueue(client.accountId, agentId, sessionId);
        send(ws, { type: "queue_action_result", action: type, ok, request_id: requestId });
      } else if (type === "queue_clear") {
        const cleared = inbox.clearQueue(client.accountId, agentId, sessionId);
        send(ws, { type: "queue_action_result", action: type, ok: true, cleared, request_id: requestId });
      }
      break;
    }

    case "stop_agent": {
      const client = clients.get(clientId);
      if (!client) {
        send(ws, { type: "error", error: "Not authenticated" });
        return;
      }
      const agentId = (msg.agent_id as string) || CHATCLAW_AGENT_ID;
      const requestId = (msg.request_id as string) || String(Date.now());
      const stopSessionId = typeof msg.session_id === "string" ? msg.session_id.trim() : "";
      if (!(await canAccountAccessAgent(client.accountId, agentId))) {
        send(ws, { type: "error", error: "Agent not allowed", request_id: requestId });
        return;
      }
      publishAgentActivity(client.accountId, agentId, "stopping", { sessionId: stopSessionId || undefined });
      try {
        await dispatchToAgent(clientId, client.accountId, "/stop", requestId, agentId, undefined, undefined, { internalCommand: "stop", sessionId: stopSessionId });
        publishAgentActivity(client.accountId, agentId, "idle", { sessionId: stopSessionId || undefined });
        sendToClientByAccountId(client.accountId, {
          type: "agent_stop_completed",
          agent_id: agentId,
          session_id: stopSessionId || undefined,
          request_id: requestId,
        });
      } catch (err) {
        publishAgentActivity(client.accountId, agentId, "failed");
        logger.error(`Failed to stop agent: ${err}`);
        sendToClientByAccountId(client.accountId, { type: "error", error: err instanceof Error ? err.message : "Failed to stop agent", request_id: requestId });
      }
      break;
    }

    case "send_image":
    case "send_audio":
    case "send_voice":
    case "send_video":
    case "send_file": {
      const client = clients.get(clientId);
      if (!client) {
        send(ws, { type: "error", error: "Not authenticated" });
        return;
      }
      const fileUrl = msg.file_url as string;
      const agentId = (msg.agent_id as string) || CHATCLAW_AGENT_ID;
      const requestId = (msg.request_id as string) || String(Date.now());
      const fileName = (msg.file_name as string) || path.basename(fileUrl || '');
      const fileSize = (msg.file_size as number) || 0;
      const duration = (msg.duration as number) || 0;
      let coverUrl = msg.cover_url as string | undefined;
      const model = (msg.model as string) || "";
      if (!(await canAccountAccessAgent(client.accountId, agentId))) {
        send(ws, { type: "error", error: "Agent not allowed", request_id: requestId });
        return;
      }

      if (!fileUrl) {
        send(ws, { type: "error", error: "Missing file_url", request_id: requestId });
        return;
      }

      let sessionId = "";
      try {
        sessionId = (await resolveSession({
          accountId: client.accountId,
          agentId,
          requested: typeof msg.session_id === "string" ? msg.session_id : "",
        })).id;
      } catch (err) {
        const message = err instanceof SessionError ? err.message : "会话不可用";
        send(ws, { type: "error", error: message, request_id: requestId });
        return;
      }

      // Same early hand-off as `send_text`: a draft send learns its session id
      // before anything is streamed back.
      try {
        // 判断文件URL是否是本地存储的URL
        let filePath: string;
        if (fileUrl.startsWith('/files/download/')) {
          // 本地文件URL，直接使用本地路径
          // 格式: /files/download/accountId/fileId
          const parts = fileUrl.replace('/files/download/', '').split('/');
          const fileId = parts.pop();
          const accountId = parts.join('/');
          if (fileId && accountId) {
            filePath = fileStorage.getFilePath(fileId, accountId);
            if (type === 'send_video') {
              await fileStorage.ensureVideoCover(fileId, accountId);
              coverUrl = fileStorage.getVideoCoverUrlPath(fileId, accountId);
            }
          } else {
            throw new Error('Invalid file URL');
          }
        } else {
          // 第三方URL，下载到本地
          filePath = await downloadAndSaveFile(fileUrl, client.accountId);
          if (type === 'send_video') {
            const localFileId = path.basename(filePath);
            await fileStorage.ensureVideoCover(localFileId, client.accountId);
            coverUrl = fileStorage.getVideoCoverUrlPath(localFileId, client.accountId);
          }
        }

        const mediaType = resolveInboundMediaType({ messageType: type });

        sendToClientByAccountId(client.accountId, {
          type: "session_resolved",
          agent_id: agentId,
          session_id: sessionId,
          request_id: requestId,
        });

        // 保存消息到数据库，获取消息 ID
        const savedMsg = await messageDB.createMessage({
          accountId: client.accountId,
          agentId,
          sessionId,
          direction: 'inbound',
          contentType: mediaType,
          content: `[${mediaType}: ${fileName}]`,
          fileUrl,
          coverUrl,
          fileName,
          fileSize,
          duration,
          requestId,
        });

        await noteSessionActivity({ sessionId, direction: 'inbound', content: `[${mediaType}: ${fileName}]` });
        sendToClientByAccountId(client.accountId, {
          type: "session_resolved",
          agent_id: agentId,
          session_id: sessionId,
          request_id: requestId,
        });
        sendToClientByAccountId(client.accountId, {
          type: "message_sent",
          request_id: requestId,
          message_id: savedMsg.id,
          agent_id: agentId,
          session_id: sessionId,
        });

        await dispatchToAgent(
          clientId,
          client.accountId,
          `[${mediaType}: ${fileName}]`,
          requestId,
          agentId,
          { type: mediaType, fileName, filePath },
          { model, sessionId },
        );
      } catch (err) {
        logger.error(`Failed to process media: ${err}`);
        sendToClientByAccountId(client.accountId, { type: "error", error: "Failed to process media", request_id: requestId });
      }
      break;
    }

    case "ping": {
      send(ws, { type: "pong" });
      break;
    }

    default:
      send(ws, { type: "error", error: `Unknown type: ${type}` });
  }
}

// ============ Dispatch to Agent ============

const CHATCLAW_AGENT_ID = "nova";

function getMimeTypeFromExt(fileName: string): string {
  const ext = fileName.toLowerCase().split('.').pop();
  const map: Record<string, string> = {
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'png': 'image/png',
    'gif': 'image/gif',
    'webp': 'image/webp',
    'mp4': 'video/mp4',
    'mov': 'video/quicktime',
    'm4a': 'audio/mp4',
    'mp3': 'audio/mpeg',
    'ogg': 'audio/ogg',
    'wav': 'audio/wav',
  };
  return map[ext || ''] || 'application/octet-stream';
}

async function dispatchToAgent(
  clientId: string,
  accountId: string,
  text: string,
  requestId: string,
  agentId?: string,
  media?: {
    type: string;
    fileName: string;
    filePath: string;
    contentType?: string;
    extraMedia?: Array<{ type?: string; filePath: string; fileName: string; contentType: string }>;
  },
  overrides?: { model?: string; sessionId?: string },
  options: { internalCommand?: "stop"; sessionId?: string } = {},
): Promise<void> {
  const log = logger.withAccount(accountId);
  const resolvedAgentId = agentId || CHATCLAW_AGENT_ID;
  const sessionId = String(overrides?.sessionId || options.sessionId || "").trim();
  const engine = getAgentEngine();

  // `/stop` aborts the in-flight turn in milliseconds (LLM stream + running tools).
  if (options.internalCommand === "stop") {
    publishAgentActivity(accountId, resolvedAgentId, "stopping", { sessionId: sessionId || undefined });
    engine.abortTurn(accountId, resolvedAgentId, sessionId || undefined);
    publishAgentActivity(accountId, resolvedAgentId, "idle", { sessionId: sessionId || undefined });
    return;
  }

  const turnMedia = media
    ? [
        {
          type: media.type as "image" | "audio" | "video" | "file",
          fileName: media.fileName,
          filePath: media.filePath,
          mimeType: media.contentType || getMimeTypeFromExt(media.fileName),
        },
        ...(media.extraMedia || []).map((extra) => ({
          type: (extra.type || resolveInboundMediaType({ fileName: extra.fileName, contentType: extra.contentType })) as "image" | "audio" | "video" | "file",
          fileName: extra.fileName,
          filePath: extra.filePath,
          mimeType: extra.contentType || getMimeTypeFromExt(extra.fileName),
        })),
      ]
    : undefined;

  const deliver = async (msg: DeliveredMessage): Promise<void> => {
    await deliverOutboundMessage({
      accountId,
      agentId: resolvedAgentId,
      sessionId,
      message: msg,
      deps: { send: (account, payload) => sendToClientByAccountId(account, payload) },
    });
  };

  updateTypingState(accountId, resolvedAgentId, true);
  sendToClientByAccountId(accountId, {
    type: "typing_start",
    agent_id: resolvedAgentId,
    session_id: sessionId,
  });

  // Execution-trace frames (turn_start / stream_delta+step / tool_call_* /
  // turn_end) plus the in-memory live snapshot backing `GET .../live-trace`.
  const trace = createTraceBroadcaster({
    accountId,
    agentId: resolvedAgentId,
    sessionId,
    send: (payload) => sendToClientByAccountId(accountId, payload),
  });

  try {
    const result = await engine.runTurn({
      accountId,
      agentId: resolvedAgentId,
      sessionId: sessionId || undefined,
      text,
      source: "chat",
      media: turnMedia,
      modelOverride: overrides?.model,
      onStreamDelta: (evt) => trace.onStreamDelta(evt),
      onTurnEvent: (evt) => trace.onTurnEvent(evt),
      onToolEvent: (evt) => trace.onToolEvent(evt),
      onContextUsage: (evt) => trace.onContextUsage(evt),
      onSessionCompacted: (evt) => trace.onSessionCompacted(evt),
      onActivity: (act) =>
        publishAgentActivity(accountId, resolvedAgentId, act.status, {
          toolName: act.toolName,
          sessionId: sessionId || undefined,
        }),
      onSteerApplied: async (steers: SteerMessage[], step: number) => {
        for (const steer of steers) {
          const display = steer.displayText || steer.text;
          const steerAttachments = Array.isArray(steer.attachments) && steer.attachments.length > 0
            ? steer.attachments
            : undefined;
          const primarySteerAtt = steerAttachments?.[0];
          const steerContentType =
            steerAttachments && steerAttachments.length === 1 && primarySteerAtt?.type && !steer.text.trim()
              ? primarySteerAtt.type
              : "text";
          const savedSteerMsg = await messageDB.createMessage({
            accountId,
            agentId: resolvedAgentId,
            sessionId,
            direction: "inbound",
            contentType: steerContentType,
            content: display,
            fileUrl: primarySteerAtt?.fileUrl,
            coverUrl: primarySteerAtt?.coverUrl,
            fileName: primarySteerAtt?.fileName,
            fileSize: primarySteerAtt?.fileSize,
            fileId: primarySteerAtt?.fileId,
            attachments: steerAttachments,
            requestId: steer.requestId,
          });
          await noteSessionActivity({ sessionId, direction: "inbound", content: display });
          sendToClientByAccountId(accountId, {
            type: "message",
            id: savedSteerMsg.id,
            request_id: steer.requestId,
            agent_id: resolvedAgentId,
            session_id: sessionId,
            direction: "inbound",
            contentType: steerContentType,
            content: display,
            fileUrl: primarySteerAtt?.fileUrl,
            coverUrl: primarySteerAtt?.coverUrl,
            fileName: primarySteerAtt?.fileName,
            fileSize: primarySteerAtt?.fileSize,
            fileId: primarySteerAtt?.fileId,
            attachments: steerAttachments,
            is_steer: true,
            timestamp: savedSteerMsg.createdAt,
          });
          sendToClientByAccountId(accountId, {
            type: "steer_applied",
            agent_id: resolvedAgentId,
            session_id: sessionId,
            steer_id: steer.id,
            request_id: steer.requestId,
            message_id: savedSteerMsg.id,
            step,
          });
        }
      },
      onDeliverMessage: deliver,
    });
    if (result.status === "failed" || result.status === "max_tokens") {
      publishAgentActivity(accountId, resolvedAgentId, "failed", { sessionId: sessionId || undefined });
    } else if (result.status === "aborted") {
      publishAgentActivity(accountId, resolvedAgentId, "idle", { sessionId: sessionId || undefined });
    } else {
      publishAgentActivity(accountId, resolvedAgentId, "succeeded", { sessionId: sessionId || undefined });
    }
  } catch (err) {
    publishAgentActivity(accountId, resolvedAgentId, "failed", { sessionId: sessionId || undefined });
    log.error(`dispatchToAgent failed: ${String(err)}`);
    throw err;
  } finally {
    updateTypingState(accountId, resolvedAgentId, false);
    sendToClientByAccountId(accountId, {
      type: "typing_stop",
      agent_id: resolvedAgentId,
      session_id: sessionId,
    });
  }
}

// ============ Send to Client ============

export function sendToClient(clientId: string, msg: Record<string, unknown>): void {
  const client = clients.get(clientId);
  if (client && client.ws.readyState === WebSocket.OPEN) {
    client.ws.send(JSON.stringify(msg));
  }
}

export function sendToClientByAccountId(accountId: string, msg: Record<string, unknown>): void {
  let sent = false;
  for (const [clientId, client] of clients) {
    if (client.accountId === accountId && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(msg));
      sent = true;
    }
  }

  // 消息仅保存到数据库，不做离线缓存
  // APP 通过 pull_messages 或 sync_messages 主动拉取
  if (!sent) {
    logger.info(`Client offline, message saved to DB for account ${accountId}`);
  }
}
