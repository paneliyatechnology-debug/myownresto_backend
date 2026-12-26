import { gzipSync, gunzipSync } from 'node:zlib';
import { NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import type { HotelAiReply } from './hotel-ai-engine';

export const AI_HISTORY_RETENTION_DAYS = 30;
export const AI_HISTORY_COMPRESS_AFTER_HOURS = 24;
export const AI_HISTORY_COMPRESS_MIN_BYTES = 1024;
export const AI_HISTORY_MAX_CONTENT_CHARS = 16000;
export const AI_HISTORY_NOTICE =
  'Chat history is automatically compressed to optimize storage and retained for 30 days (1 month). Conversations older than 1 month are permanently deleted and cannot be recovered.';

const GZ_PREFIX = 'gz:';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86400000;

export function compressChatContent(text: string, force = false): { content: string; compressed: boolean } {
  const safe = text.length > AI_HISTORY_MAX_CONTENT_CHARS
    ? text.slice(0, AI_HISTORY_MAX_CONTENT_CHARS) + '\n[Truncated]'
    : text;
  const rawBytes = Buffer.byteLength(safe, 'utf8');
  if (!force && rawBytes < AI_HISTORY_COMPRESS_MIN_BYTES) {
    return { content: safe, compressed: false };
  }
  const zipped = GZ_PREFIX + gzipSync(Buffer.from(safe, 'utf8')).toString('base64');
  if (Buffer.byteLength(zipped, 'utf8') < rawBytes) {
    return { content: zipped, compressed: true };
  }
  return { content: safe, compressed: false };
}

export function decompressChatContent(stored: string, compressedFlag?: boolean): string {
  if ((compressedFlag || stored.startsWith(GZ_PREFIX)) && stored.startsWith(GZ_PREFIX)) {
    try {
      return gunzipSync(Buffer.from(stored.slice(GZ_PREFIX.length), 'base64')).toString('utf8');
    } catch {
      return '[Unable to decompress message]';
    }
  }
  return stored;
}

function makeTitle(question: string): string {
  const clean = question.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New chat';
  return clean.length > 80 ? clean.slice(0, 77).trimEnd() + '…' : clean;
}

function expiresAtIso(updatedAt: Date | string): string {
  const d = new Date(updatedAt);
  return new Date(d.getTime() + AI_HISTORY_RETENTION_DAYS * DAY_MS).toISOString();
}

function compactReplyMetadata(reply: Partial<HotelAiReply>, compressed: boolean): Record<string, unknown> {
  const meta: Record<string, unknown> = {
    compressed,
    ...(reply.intent ? { intent: reply.intent } : {}),
    ...(reply.provider ? { provider: reply.provider } : {}),
    ...(reply.model ? { model: reply.model } : {}),
    ...(reply.toolsUsed?.length ? { toolsUsed: reply.toolsUsed.slice(0, 10) } : {}),
    ...(reply.topic ? { topic: reply.topic } : {}),
    ...(reply.draft ? { draft: true } : {}),
  };
  // Store invoices metadata so settled PDF download buttons continue working when viewing history.
  if (Array.isArray(reply.invoices) && reply.invoices.length) {
    meta.invoices = reply.invoices.slice(0, 10);
  }
  // Never store unconfirmed orderDraft/proposal action payloads for replay from old history.
  // Confirmed orders are recorded separately via recordConfirmedOrderInHistory.
  return meta;
}

export async function runAiHistoryMaintenance(db: Pick<DataSource, 'query'>): Promise<{
  deletedConversations: number;
  deletedMessages: number;
  compressedMessages: number;
}> {
  // 1. Permanently delete conversations inactive for > 30 days (cascades to ai_messages).
  const delConv = await db.query(
    `DELETE FROM ai_conversations WHERE updated_at < now() - ($1::int * interval '1 day') RETURNING id`,
    [AI_HISTORY_RETENTION_DAYS],
  );
  // 2. Also purge any individual messages older than 30 days inside long-lived threads.
  const delMsg = await db.query(
    `DELETE FROM ai_messages WHERE created_at < now() - ($1::int * interval '1 day') RETURNING id`,
    [AI_HISTORY_RETENTION_DAYS],
  );
  // 3. Compress uncompressed messages older than 24 hours (batch of up to 200 per pass).
  const candidates = (await db.query(
    `SELECT id, content, metadata
     FROM ai_messages
     WHERE created_at < now() - ($1::int * interval '1 hour')
       AND coalesce((metadata->>'compressed')::boolean, false) = false
       AND content NOT LIKE 'gz:%'
       AND octet_length(content) >= 200
     ORDER BY created_at ASC
     LIMIT 200`,
    [AI_HISTORY_COMPRESS_AFTER_HOURS],
  )) as Array<{ id: string; content: string; metadata: Record<string, unknown> }>;

  let compressedMessages = 0;
  for (const row of candidates) {
    const result = compressChatContent(row.content, true);
    if (!result.compressed) continue;
    await db.query(
      `UPDATE ai_messages SET content=$2, metadata = coalesce(metadata,'{}'::jsonb) || '{"compressed":true}'::jsonb WHERE id=$1`,
      [row.id, result.content],
    );
    compressedMessages++;
  }

  return {
    deletedConversations: Array.isArray(delConv?.[0]) ? delConv[0].length : delConv.length ?? 0,
    deletedMessages: Array.isArray(delMsg?.[0]) ? delMsg[0].length : delMsg.length ?? 0,
    compressedMessages,
  };
}

export async function saveAiTurn(
  db: Pick<DataSource, 'query'>,
  actor: AuthenticatedUser,
  params: {
    conversationId?: string;
    question: string;
    reply: HotelAiReply;
  },
): Promise<{ conversationId: string; assistantMessageId: string; expiresAt: string; retentionDays: number }> {
  const scope = [actor.tenantId, actor.outletId, actor.userId];
  let convId: string | undefined;

  if (params.conversationId && UUID_RE.test(params.conversationId)) {
    const [existing] = await db.query(
      `SELECT id FROM ai_conversations
       WHERE id=$4 AND tenant_id=$1 AND outlet_id=$2 AND user_id=$3
         AND updated_at >= now() - ($5::int * interval '1 day')
       LIMIT 1`,
      [...scope, params.conversationId, AI_HISTORY_RETENTION_DAYS],
    );
    if (existing?.id) convId = existing.id;
  }

  if (!convId) {
    const [created] = await db.query(
      `INSERT INTO ai_conversations (tenant_id, outlet_id, user_id, title)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [...scope, makeTitle(params.question)],
    );
    convId = created.id;
  }

  const userStored = compressChatContent(params.question);
  const assistantStored = compressChatContent(params.reply.answer || '');

  await db.query(
    `INSERT INTO ai_messages (conversation_id, role, content, metadata)
     VALUES ($1, 'user', $2, $3::jsonb)`,
    [convId, userStored.content, JSON.stringify({ compressed: userStored.compressed })],
  );

  const [savedAssistant] = await db.query(
    `INSERT INTO ai_messages (conversation_id, role, content, metadata)
     VALUES ($1, 'assistant', $2, $3::jsonb)
     RETURNING id`,
    [
      convId,
      assistantStored.content,
      JSON.stringify(compactReplyMetadata(params.reply, assistantStored.compressed)),
    ],
  );

  const [updated] = await db.query(
    `UPDATE ai_conversations SET updated_at = now() WHERE id = $1 RETURNING updated_at`,
    [convId],
  );

  return {
    conversationId: convId!,
    assistantMessageId: savedAssistant.id,
    expiresAt: expiresAtIso(updated?.updated_at ?? new Date()),
    retentionDays: AI_HISTORY_RETENTION_DAYS,
  };
}

export async function recordConfirmedOrderInHistory(
  db: Pick<DataSource, 'query'>,
  actor: AuthenticatedUser,
  conversationId: string | undefined,
  messageId: string | undefined,
  confirmedOrder: Record<string, unknown>,
): Promise<void> {
  if (!conversationId || !UUID_RE.test(conversationId)) return;
  const [conv] = await db.query(
    `SELECT id FROM ai_conversations
     WHERE id=$4 AND tenant_id=$1 AND outlet_id=$2 AND user_id=$3
       AND updated_at >= now() - ($5::int * interval '1 day') LIMIT 1`,
    [actor.tenantId, actor.outletId, actor.userId, conversationId, AI_HISTORY_RETENTION_DAYS],
  );
  if (!conv) return;

  if (messageId && UUID_RE.test(messageId)) {
    await db.query(
      `UPDATE ai_messages
       SET metadata = coalesce(metadata,'{}'::jsonb) || jsonb_build_object('confirmedOrder', $3::jsonb)
       WHERE id=$2 AND conversation_id=$1 AND role='assistant'`,
      [conv.id, messageId, JSON.stringify(confirmedOrder)],
    );
  } else {
    const answerText = typeof confirmedOrder.answer === 'string' ? confirmedOrder.answer : 'Order confirmed.';
    await db.query(
      `INSERT INTO ai_messages (conversation_id, role, content, metadata)
       VALUES ($1, 'assistant', $2, $3::jsonb)`,
      [conv.id, answerText, JSON.stringify({ compressed: false, intent: 'order_confirmed', confirmedOrder })],
    );
  }
  await db.query(`UPDATE ai_conversations SET updated_at = now() WHERE id=$1`, [conv.id]);
}

export async function listAiConversations(
  db: Pick<DataSource, 'query'>,
  actor: AuthenticatedUser,
) {
  // Opportunistically delete expired chats for this user so expired rows never surface.
  await db.query(
    `DELETE FROM ai_conversations
     WHERE tenant_id=$1 AND outlet_id=$2 AND user_id=$3
       AND updated_at < now() - ($4::int * interval '1 day')`,
    [actor.tenantId, actor.outletId, actor.userId, AI_HISTORY_RETENTION_DAYS],
  );

  const rows = (await db.query(
    `SELECT c.id, c.title, c.created_at, c.updated_at,
            count(m.id)::int AS message_count,
            bool_or(coalesce((m.metadata->>'compressed')::boolean, false)) AS has_compressed
     FROM ai_conversations c
     LEFT JOIN ai_messages m ON m.conversation_id = c.id
       AND m.created_at >= now() - ($4::int * interval '1 day')
     WHERE c.tenant_id=$1 AND c.outlet_id=$2 AND c.user_id=$3
       AND c.updated_at >= now() - ($4::int * interval '1 day')
     GROUP BY c.id
     ORDER BY c.updated_at DESC
     LIMIT 50`,
    [actor.tenantId, actor.outletId, actor.userId, AI_HISTORY_RETENTION_DAYS],
  )) as Array<{
    id: string;
    title: string | null;
    created_at: Date;
    updated_at: Date;
    message_count: number;
    has_compressed: boolean;
  }>;

  return {
    retentionDays: AI_HISTORY_RETENTION_DAYS,
    retentionNotice: AI_HISTORY_NOTICE,
    conversations: rows.map((r) => ({
      id: r.id,
      title: r.title || 'Conversation',
      messageCount: r.message_count,
      compressed: Boolean(r.has_compressed),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      expiresAt: expiresAtIso(r.updated_at),
    })),
  };
}

export async function getAiConversation(
  db: Pick<DataSource, 'query'>,
  actor: AuthenticatedUser,
  conversationId: string,
) {
  if (!UUID_RE.test(conversationId || '')) {
    throw new NotFoundException('Conversation not found or expired.');
  }
  const [conv] = await db.query(
    `SELECT id, title, created_at, updated_at
     FROM ai_conversations
     WHERE id=$4 AND tenant_id=$1 AND outlet_id=$2 AND user_id=$3
       AND updated_at >= now() - ($5::int * interval '1 day')
     LIMIT 1`,
    [actor.tenantId, actor.outletId, actor.userId, conversationId, AI_HISTORY_RETENTION_DAYS],
  );
  if (!conv) {
    throw new NotFoundException('This conversation is no longer available (expired after 30 days or deleted).');
  }

  const msgs = (await db.query(
    `SELECT id, role, content, metadata, created_at
     FROM ai_messages
     WHERE conversation_id=$1 AND created_at >= now() - ($2::int * interval '1 day')
     ORDER BY created_at ASC, id ASC
     LIMIT 120`,
    [conv.id, AI_HISTORY_RETENTION_DAYS],
  )) as Array<{
    id: string;
    role: string;
    content: string;
    metadata: Record<string, any>;
    created_at: Date;
  }>;

  return {
    retentionDays: AI_HISTORY_RETENTION_DAYS,
    retentionNotice: AI_HISTORY_NOTICE,
    conversation: {
      id: conv.id,
      title: conv.title || 'Conversation',
      createdAt: conv.created_at,
      updatedAt: conv.updated_at,
      expiresAt: expiresAtIso(conv.updated_at),
    },
    messages: msgs.map((m) => ({
      id: m.id,
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: decompressChatContent(m.content, Boolean(m.metadata?.compressed)),
      compressed: Boolean(m.metadata?.compressed),
      metadata: {
        ...(m.metadata?.intent ? { intent: m.metadata.intent } : {}),
        ...(m.metadata?.provider ? { provider: m.metadata.provider } : {}),
        ...(m.metadata?.model ? { model: m.metadata.model } : {}),
        ...(Array.isArray(m.metadata?.toolsUsed) ? { toolsUsed: m.metadata.toolsUsed } : {}),
        ...(m.metadata?.topic ? { topic: m.metadata.topic } : {}),
        ...(Array.isArray(m.metadata?.invoices) ? { invoices: m.metadata.invoices } : {}),
        ...(m.metadata?.confirmedOrder ? { confirmedOrder: m.metadata.confirmedOrder } : {}),
      },
      createdAt: m.created_at,
    })),
  };
}

export async function deleteAiConversation(
  db: Pick<DataSource, 'query'>,
  actor: AuthenticatedUser,
  conversationId: string,
) {
  if (!UUID_RE.test(conversationId || '')) {
    throw new NotFoundException('Conversation not found.');
  }
  const deleted = await db.query(
    `DELETE FROM ai_conversations
     WHERE id=$4 AND tenant_id=$1 AND outlet_id=$2 AND user_id=$3
     RETURNING id`,
    [actor.tenantId, actor.outletId, actor.userId, conversationId],
  );
  const rows = Array.isArray(deleted?.[0]) ? deleted[0] : deleted;
  if (!rows?.length) {
    throw new NotFoundException('Conversation not found.');
  }
  return { deleted: true, id: conversationId };
}
