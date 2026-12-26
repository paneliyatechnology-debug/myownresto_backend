import { NotFoundException } from '@nestjs/common';
import {
  AI_HISTORY_RETENTION_DAYS,
  compressChatContent,
  decompressChatContent,
  deleteAiConversation,
  getAiConversation,
  listAiConversations,
  runAiHistoryMaintenance,
  saveAiTurn,
} from './ai-history';

const CONV_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MSG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const actor: any = {
  userId: 'u-1',
  tenantId: 't-1',
  outletId: 'o-1',
  roleName: 'owner',
};

describe('AI chat history, compression & 30-day retention', () => {
  it('compresses large text with gzip and transparently decompresses it', () => {
    const original = 'Sales summary today ₹12,500.00 · Top dish Masala Dosa. '.repeat(60);
    const compressed = compressChatContent(original);
    expect(compressed.compressed).toBe(true);
    expect(compressed.content.startsWith('gz:')).toBe(true);
    expect(Buffer.byteLength(compressed.content, 'utf8')).toBeLessThan(Buffer.byteLength(original, 'utf8'));
    expect(decompressChatContent(compressed.content, true)).toBe(original);
  });

  it('leaves short messages uncompressed unless forced', () => {
    const short = 'Hi, today sales ₹500.';
    expect(compressChatContent(short)).toEqual({ content: short, compressed: false });
  });

  it('saves user & assistant turns without leaking unconfirmed orderDraft payloads', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ id: CONV_ID }]) // insert conversation
      .mockResolvedValueOnce([]) // insert user msg
      .mockResolvedValueOnce([{ id: MSG_ID }]) // insert assistant msg
      .mockResolvedValueOnce([{ updated_at: new Date('2026-12-26T12:00:00Z') }]); // update updated_at

    const saved = await saveAiTurn({ query }, actor, {
      question: 'T2 par 2 dosa order banavo',
      reply: {
        intent: 'order',
        provider: 'gemini',
        answer: 'Draft ready below.',
        draft: true,
        orderDraft: { outletId: 'o-1', items: [], estimatedTotalPaise: 20000 },
        toolsUsed: ['search_menu', 'create_order_draft'],
      },
    });

    expect(saved.conversationId).toBe(CONV_ID);
    expect(saved.assistantMessageId).toBe(MSG_ID);
    expect(saved.retentionDays).toBe(AI_HISTORY_RETENTION_DAYS);
    const assistantMeta = JSON.parse(query.mock.calls[2][1][2]);
    expect(assistantMeta.orderDraft).toBeUndefined();
    expect(assistantMeta.toolsUsed).toEqual(['search_menu', 'create_order_draft']);
  });

  it('purges >30-day conversations and compresses older messages during maintenance', async () => {
    const longOld = 'Historical restaurant sales report line item details. '.repeat(20);
    const query = jest
      .fn()
      .mockResolvedValueOnce([[{ id: 'old-c1' }], 1]) // delete old convs
      .mockResolvedValueOnce([[{ id: 'old-m1' }, { id: 'old-m2' }], 2]) // delete old msgs
      .mockResolvedValueOnce([{ id: 'm-compress', content: longOld, metadata: {} }]) // candidates
      .mockResolvedValueOnce([]); // update compressed

    const stats = await runAiHistoryMaintenance({ query });
    expect(stats).toEqual({
      deletedConversations: 1,
      deletedMessages: 2,
      compressedMessages: 1,
    });
    expect(query.mock.calls[3][1][1].startsWith('gz:')).toBe(true);
  });

  it('lists only current user/outlet chats within 30 days and returns retention notice', async () => {
    const now = new Date('2026-12-26T12:00:00Z');
    const query = jest
      .fn()
      .mockResolvedValueOnce([]) // opportunistic delete expired
      .mockResolvedValueOnce([
        { id: CONV_ID, title: 'Sales check', created_at: now, updated_at: now, message_count: 4, has_compressed: true },
      ]);

    const res = await listAiConversations({ query }, actor);
    expect(res.retentionDays).toBe(30);
    expect(res.retentionNotice).toContain('30 days');
    expect(res.conversations[0]).toMatchObject({
      id: CONV_ID,
      title: 'Sales check',
      messageCount: 4,
      compressed: true,
    });
    expect(query.mock.calls[1][1]).toEqual(['t-1', 'o-1', 'u-1', 30]);
  });

  it('decompresses saved messages and rejects expired/invalid conversations', async () => {
    const text = 'Detailed sales briefing content. '.repeat(40);
    const packed = compressChatContent(text);
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ id: CONV_ID, title: 'Briefing', created_at: new Date(), updated_at: new Date() }])
      .mockResolvedValueOnce([
        { id: 'm1', role: 'user', content: 'Shift briefing', metadata: {}, created_at: new Date() },
        { id: 'm2', role: 'assistant', content: packed.content, metadata: { compressed: true, provider: 'gemini' }, created_at: new Date() },
      ]);

    const conv = await getAiConversation({ query }, actor, CONV_ID);
    expect(conv.messages[1].content).toBe(text);
    expect(conv.messages[1].compressed).toBe(true);

    query.mockResolvedValueOnce([]);
    await expect(getAiConversation({ query }, actor, CONV_ID)).rejects.toThrow(NotFoundException);
    await expect(deleteAiConversation({ query }, actor, 'bad-id')).rejects.toThrow(NotFoundException);
  });
});
