import * as filesDB from '../db/files.js';
import * as messageDB from '../db/message.js';
import { shouldSkipFilesDbRecord } from '../media/filePolicy.js';
import { uploadFileAs } from '../media/upload.js';
import type { DeliveredMessage } from '../engine/types.js';
import { logger } from '../util/logger.js';

/**
 * Outbound chat delivery shared by every surface (websocket chat, project /
 * document / memo dispatchers).
 *
 * Two rules matter here:
 *
 * 1. Text lives in its own bubble. A voice message therefore becomes two rows:
 *    the short "语音已发送" text plus a `content_type: "audio"` row, instead of
 *    one row with a wall of text glued to the audio.
 * 2. Only attachments carry files. The client renders a `content_type: "audio"`
 *    row as a voice bubble and ignores `content`, so no Markdown link ever has
 *    to reach the user (protected `/files/...` URLs 401 without a token).
 *
 * Execution trace: `turn_id` / `trace` ride along with the reply so a transcript
 * load needs no extra request. When a turn produced *only* an attachment (e.g.
 * "here is your voice note" with no text), the trace is attached to the first
 * attachment row — otherwise the user could never inspect what happened.
 */

export interface OutboundDeliveryDeps {
  /** Websocket broadcast, injected to avoid a media → websocket import cycle. */
  send: (accountId: string, payload: Record<string, unknown>) => void;
}

interface TracePayload {
  turnId?: string;
  trace?: DeliveredMessage['trace'];
}

async function persistText(
  accountId: string,
  agentId: string,
  sessionId: string,
  text: string,
  send: OutboundDeliveryDeps['send'],
  tracePayload: TracePayload = {},
): Promise<void> {
  const savedMsg = await messageDB.createMessage({
    accountId,
    agentId,
    sessionId,
    direction: 'outbound',
    contentType: 'text',
    content: text,
    turnId: tracePayload.turnId,
    trace: tracePayload.trace,
  });
  send(accountId, {
    type: 'message',
    id: savedMsg.id,
    agent_id: agentId,
    session_id: sessionId,
    timestamp: savedMsg.createdAt,
    contentType: 'text',
    content: text,
    read: savedMsg.read,
    turn_id: tracePayload.turnId,
    trace: tracePayload.trace,
  });
}

async function persistAttachment(
  accountId: string,
  agentId: string,
  sessionId: string,
  attachment: NonNullable<DeliveredMessage['attachments']>[number],
  send: OutboundDeliveryDeps['send'],
  tracePayload: TracePayload = {},
): Promise<void> {
  const contentType = (attachment.type || 'file').toLowerCase();
  const finalFileName = await filesDB.resolveAvailableFileName(accountId, attachment.fileName || 'file');
  // No explicit contentType here: uploadFileAs infers the MIME from the extension
  // (audio/mpeg). Storing the coarse `audio` tag there would make the download
  // response advertise an unusable `Content-Type`.
  const uploadResult = await uploadFileAs(attachment.filePath, accountId, finalFileName);
  const parsedSize = uploadResult.fileSize ? parseInt(uploadResult.fileSize, 10) : 0;
  const fileSize = Number.isNaN(parsedSize) ? 0 : parsedSize;
  // The producer may know the duration better than ffprobe (e.g. exact TTS length).
  const duration = attachment.durationMs ?? uploadResult.duration ?? 0;
  const content = (attachment.caption || '').trim();

  const savedMsg = await messageDB.createMessage({
    accountId,
    agentId,
    sessionId,
    direction: 'outbound',
    contentType,
    content,
    fileUrl: uploadResult.fileUrl,
    coverUrl: uploadResult.coverUrl,
    fileName: uploadResult.fileName,
    fileSize,
    duration: duration > 0 ? duration : undefined,
    fileId: uploadResult.id,
    turnId: tracePayload.turnId,
    trace: tracePayload.trace,
  });

  if (uploadResult.id && !shouldSkipFilesDbRecord({
    contentType,
    fileName: uploadResult.fileName,
    fileUrl: uploadResult.fileUrl,
    mimeType: uploadResult.fileType,
  })) {
    await filesDB.createFileRecord({
      fileId: uploadResult.id,
      fileUrl: uploadResult.fileUrl,
      coverUrl: uploadResult.coverUrl,
      fileName: uploadResult.fileName,
      fileSize,
      duration: duration > 0 ? duration : undefined,
      contentType,
      accountId,
      agentId,
    });
  }

  send(accountId, {
    type: 'message',
    id: savedMsg.id,
    agent_id: agentId,
    session_id: sessionId,
    timestamp: savedMsg.createdAt,
    contentType,
    content,
    fileUrl: uploadResult.fileUrl,
    coverUrl: uploadResult.coverUrl,
    fileName: uploadResult.fileName,
    fileSize: savedMsg.fileSize,
    duration: savedMsg.duration,
    read: savedMsg.read,
    turn_id: tracePayload.turnId,
    trace: tracePayload.trace,
  });
}

export async function deliverOutboundMessage(params: {
  accountId: string;
  agentId: string;
  sessionId: string;
  message: DeliveredMessage;
  deps: OutboundDeliveryDeps;
}): Promise<void> {
  const { accountId, agentId, message, deps } = params;
  const sessionId = String(params.sessionId || '');
  if (!sessionId) {
    // Last-resort guard. An empty id is persisted as NULL, producing a reply that no
    // transcript query can ever find — it looks like the answer vanished on refresh.
    // runSurfaceTurn resolves the conversation up front, so reaching here is a bug.
    logger.error(`deliverOutboundMessage without sessionId (${accountId}/${agentId}) — reply would be orphaned`);
  }
  const replyText = (message.text ?? '').trim();
  const attachments = message.attachments ?? [];
  const trace: TracePayload = {
    turnId: message.turnId ? String(message.turnId) : undefined,
    trace: message.trace,
  };
  const hasTrace = Boolean(trace.turnId || trace.trace);

  if (attachments.length === 0) {
    if (replyText) await persistText(accountId, agentId, sessionId, replyText, deps.send, trace);
    return;
  }

  // Text first so the voice bubble sits under its own sentence, like any chat.
  if (replyText) {
    await persistText(accountId, agentId, sessionId, replyText, deps.send, trace);
  }

  for (const [index, attachment] of attachments.entries()) {
    try {
      // Attachment-only reply: the first attachment carries the trace so the
      // panel is still reachable from the transcript.
      const attachTrace = !replyText && index === 0 && hasTrace ? trace : {};
      await persistAttachment(accountId, agentId, sessionId, attachment, deps.send, attachTrace);
    } catch (err) {
      // One bad file must not swallow the rest of the turn's deliverables.
      logger.error(
        `deliver attachment failed (${accountId}/${agentId}, ${attachment.type}:${attachment.fileName}): ${String(err)}`,
      );
    }
  }
}
