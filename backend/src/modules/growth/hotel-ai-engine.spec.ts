import { allowedToolsFor } from './hotel-ai-tools';
import { askHotelAi, sanitizeHistory } from './hotel-ai-engine';

const ITEM_1 = '11111111-1111-4111-8111-111111111111';
const TABLE_3 = '33333333-3333-4333-8333-333333333333';

const owner: any = {
  userId: 'u-1',
  tenantId: 't-1',
  outletId: 'o-1',
  name: 'Owner',
  roleName: 'owner',
  features: ['ai', 'pos', 'orders', 'tables', 'kds', 'menu', 'reports', 'inventory', 'bookings', 'loyalty', 'adstudio', 'staff', 'expenses', 'online_orders'],
  permissions: ['view_reports', 'create_order', 'settle_bill', 'edit_menu', 'manage_stock', 'manage_bookings', 'manage_staff', 'update_kds'],
};

const waiter: any = {
  userId: 'u-2',
  tenantId: 't-1',
  outletId: 'o-1',
  name: 'Waiter',
  roleName: 'waiter',
  features: ['ai', 'pos', 'tables'],
  permissions: ['create_order'],
};

describe('Hotel AI Engine & Tools', () => {
  const originalFetch = global.fetch;
  const origGem = process.env.GEMINI_API_KEY;
  const origOai = process.env.OPENAI_API_KEY;

  afterEach(() => {
    global.fetch = originalFetch;
    if (origGem === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGem;
    if (origOai === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = origOai;
  });

  it('filters tool declarations strictly by role and plan', () => {
    const ownerTools = allowedToolsFor(owner).map((t) => t.name);
    const waiterTools = allowedToolsFor(waiter).map((t) => t.name);
    expect(ownerTools).toContain('get_sales_summary');
    expect(ownerTools).toContain('create_order_draft');
    expect(ownerTools).toContain('propose_menu_availability');
    expect(ownerTools).toContain('get_inventory_status');
    expect(ownerTools).toContain('get_bookings_and_waitlist');
    expect(waiterTools).toContain('search_menu');
    expect(waiterTools).toContain('create_order_draft');
    expect(waiterTools).toContain('get_tables_status');
    expect(waiterTools).not.toContain('get_sales_summary');
    expect(waiterTools).not.toContain('propose_menu_availability');
    expect(waiterTools).not.toContain('get_inventory_status');
  });

  it('sanitizes conversation history cleanly', () => {
    const h = sanitizeHistory([
      { role: 'assistant', text: 'leading assistant removed' },
      { role: 'user', text: '  hello  ' },
      { role: 'model', text: 'hi there' },
      { role: 'user', text: '' },
    ]);
    expect(h).toEqual([
      { role: 'user', text: 'hello' },
      { role: 'assistant', text: 'hi there' },
    ]);
  });

  it('executes multi-step Gemini tool calls (search_menu -> create_order_draft with tableCode)', async () => {
    process.env.GEMINI_API_KEY = 'test-gem-key';
    delete process.env.OPENAI_API_KEY;

    const query = jest.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM outlets')) return [{ name: 'Royal Rasoi', outlet_type: 'dine_in' }];
      if (sql.includes('FROM items i')) {
        return [{
          id: ITEM_1,
          name: 'Masala Dosa',
          category: 'South Indian',
          dietary_type: 'veg',
          base_price_paise: 12000,
          discounted_price_paise: null,
          gst_rate: 5,
          gst_mode: 'exclusive',
          kitchen_station: 'south',
          prep_time_mins: 12,
          is_available: true,
          dine_in_available: true,
          variants: [],
        }];
      }
      if (sql.includes('FROM items WHERE')) {
        return [{
          id: ITEM_1,
          name: 'Masala Dosa',
          base_price_paise: 12000,
          discounted_price_paise: null,
          gst_rate: 5,
          gst_mode: 'exclusive',
          is_available: true,
          dine_in_available: true,
        }];
      }
      if (sql.includes('FROM tables WHERE')) {
        return [{ id: TABLE_3, code: 'T3', status: 'free', active_order_id: null, merged_into_table_id: null }];
      }
      return [];
    });

    const responses = [
      {
        candidates: [{
          content: {
            parts: [{ functionCall: { name: 'search_menu', args: { query: 'dosa' } }, thoughtSignature: 'sig-1' }],
          },
        }],
      },
      {
        candidates: [{
          content: {
            parts: [{ functionCall: { name: 'create_order_draft', args: { items: [{ itemId: ITEM_1, quantity: 2 }], tableCode: 'T3' } }, thoughtSignature: 'sig-2' }],
          },
        }],
      },
      {
        candidates: [{
          content: {
            parts: [{ text: 'T3 mate 2 Masala Dosa no draft ready che. Niche Confirm & Send KOT par tap karo!' }],
          },
        }],
      },
    ];
    let callIdx = 0;
    const bodies: any[] = [];
    global.fetch = jest.fn(async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => responses[callIdx++] } as any;
    }) as any;

    const reply = await askHotelAi({ query } as any, owner, 'T3 par 2 masala dosa order banavo', null, []);
    expect(reply.provider).toBe('gemini');
    expect(reply.toolsUsed).toEqual(['search_menu', 'create_order_draft']);
    expect(reply.orderDraft).toEqual({
      outletId: 'o-1',
      items: [{ itemId: ITEM_1, name: 'Masala Dosa', quantity: 2, unitPricePaise: 12000, gstRate: 5, gstMode: 'exclusive' }],
      estimatedTotalPaise: 25200,
      suggestedTableId: TABLE_3,
      suggestedTableCode: 'T3',
    });
    expect(reply.answer).toContain('Confirm & Send KOT');
    // Verify thoughtSignature was preserved on model turn
    expect(bodies[1].contents[1].parts[0].thoughtSignature).toBe('sig-1');
  });

  it('falls back cleanly to local router when LLM APIs fail', async () => {
    process.env.GEMINI_API_KEY = 'test-gem-key';
    delete process.env.OPENAI_API_KEY;
    global.fetch = jest.fn(async () => ({ ok: false, status: 500 })) as any;

    const query = jest.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM outlets')) return [{ name: 'Royal Rasoi', outlet_type: 'dine_in' }];
      return [{ sales: 50000, bills: 4, discount: 0, voids: 0 }];
    });

    const reply = await askHotelAi({ query } as any, owner, 'Sales today');
    expect(reply.provider).toBe('resto-local');
    expect(reply.answer).toContain('₹500.00');
  });
});
