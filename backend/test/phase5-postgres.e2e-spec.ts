import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { DataSource } from 'typeorm';
import { HttpExceptionFilter } from '../src/common/http-exception.filter';
import { PermissionKey, RoleName } from '../src/modules/auth/constants/permissions.constant';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/rasoios_test';

// Force AppModule to connect ONLY to the isolated test DB
process.env.DATABASE_URL = TEST_DB_URL;
process.env.KOT_PRINTER_ROUTES = '[]';

import { PrinterService } from '../src/modules/kot/printer.service';
import { AppModule } from '../src/app.module';

describe('Phase 5 Real PostgreSQL E2E (Orders, KOT, Payments, Auth, Khata)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let ds: DataSource;

  let tenantId: string;
  let outletId: string;
  let managerToken: string;
  let waiterToken: string;
  let waiterUserId: string;
  let itemAId: string;
  let itemBId: string;
  let table1Id: string;
  let table2Id: string;
  let table3Id: string;

  async function api(path: string, method = 'GET', body?: unknown, token?: string, headers?: Record<string, string>) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(headers || {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return {
      status: res.status, body: json,
      encoding: res.headers.get('content-encoding'),
      preference: res.headers.get('preference-applied'),
    };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0);
    const addr = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    ds = app.get(DataSource);

    // Seed isolated test tenant via /api/v1/auth/signup
    const phone = `+9199${Date.now().toString().slice(-8)}`;
    const signup = await api('/api/v1/auth/signup', 'POST', {
      businessName: 'Phase5 E2E Bistro',
      ownerName: 'E2E Owner',
      ownerPhone: phone,
      outletName: 'Test Outlet',
      outletCode: `T-${Date.now().toString().slice(-5)}`,
      ownerPin: '1234',
    });
    expect(signup.status).toBe(201);
    managerToken = signup.body.tokens.accessToken;
    tenantId = signup.body.tenant.id;
    outletId = signup.body.outlet.id;

    // Create a waiter staff user via /api/v1/staff
    const waiterRes = await api(
      '/api/v1/staff',
      'POST',
      {
        outletId,
        name: 'E2E Waiter',
        role: RoleName.WAITER,
        pin: '4321',
      },
      managerToken,
    );
    expect(waiterRes.status).toBe(201);
    waiterUserId = waiterRes.body.id;

    // Login waiter via /api/v1/auth/pin-login
    const waiterLogin = await api('/api/v1/auth/pin-login', 'POST', {
      tenantId,
      outletId,
      userId: waiterUserId,
      pin: '4321',
    });
    expect(waiterLogin.status).toBe(201);
    waiterToken = waiterLogin.body.accessToken;

    // Create category & 2 menu items (5% exclusive GST)
    const cat = await api('/api/v1/menu/categories', 'POST', { name: 'E2E Mains' }, managerToken);
    expect(cat.status).toBe(201);

    const itemA = await api(
      '/api/v1/menu/items',
      'POST',
      {
        categoryId: cat.body.id,
        name: 'E2E Paneer',
        basePricePaise: 15000,
        gstRate: 5,
        gstMode: 'exclusive',
        kitchenStation: 'tandoor',
      },
      managerToken,
    );
    expect(itemA.status).toBe(201);
    itemAId = itemA.body.id ?? itemA.body.item?.id;

    const itemB = await api(
      '/api/v1/menu/items',
      'POST',
      {
        categoryId: cat.body.id,
        name: 'E2E Dal',
        basePricePaise: 20000,
        gstRate: 5,
        gstMode: 'exclusive',
        kitchenStation: 'curry',
      },
      managerToken,
    );
    expect(itemB.status).toBe(201);
    itemBId = itemB.body.id ?? itemB.body.item?.id;

    // Insert 1 area and 3 tables directly in rasoios_test
    const [area] = await ds.query(
      `INSERT INTO areas (tenant_id, outlet_id, name, sort_order) VALUES ($1, $2, 'E2E Hall', 1) RETURNING id`,
      [tenantId, outletId],
    );
    const [t1] = await ds.query(
      `INSERT INTO tables (tenant_id, outlet_id, area_id, code, name, capacity) VALUES ($1, $2, $3, 'T1', 'Table 1', 4) RETURNING id`,
      [tenantId, outletId, area.id],
    );
    const [t2] = await ds.query(
      `INSERT INTO tables (tenant_id, outlet_id, area_id, code, name, capacity) VALUES ($1, $2, $3, 'T2', 'Table 2', 4) RETURNING id`,
      [tenantId, outletId, area.id],
    );
    const [t3] = await ds.query(
      `INSERT INTO tables (tenant_id, outlet_id, area_id, code, name, capacity) VALUES ($1, $2, $3, 'T3', 'Table 3', 4) RETURNING id`,
      [tenantId, outletId, area.id],
    );
    table1Id = t1.id;
    table2Id = t2.id;
    table3Id = t3.id;
  }, 30000);

  afterAll(async () => {
    if (ds && tenantId) {
      await ds.query(`DELETE FROM acc_receivable_transactions WHERE tenant_id = $1`, [tenantId]);
      await ds.query(`DELETE FROM acc_receivables WHERE tenant_id = $1`, [tenantId]);
      await ds.query(`DELETE FROM acc_journal_lines WHERE journal_id IN (SELECT id FROM acc_journal_entries WHERE tenant_id = $1)`, [tenantId]);
      await ds.query(`DELETE FROM acc_journal_entries WHERE tenant_id = $1`, [tenantId]);
      await ds.query(`DELETE FROM acc_financial_periods WHERE tenant_id = $1`, [tenantId]);
      await ds.query(`DELETE FROM acc_accounts WHERE tenant_id = $1`, [tenantId]);
      await ds.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    }
    if (app) await app.close();
  });

  it('1. Enforces RBAC permissions and persistent 5-attempt PIN lockout in PostgreSQL', async () => {
    // Waiter cannot collect receivables (requires SETTLE_BILL)
    const forbidCollect = await api(
      '/api/v1/accounting/receivables/00000000-0000-0000-0000-000000000001/collect',
      'POST',
      { amountPaise: 100, idempotencyKey: 'k1' },
      waiterToken,
    );
    expect(forbidCollect.status).toBe(403);

    // 5 failed PIN attempts -> persistent lockout in audit_logs
    for (let i = 0; i < 5; i += 1) {
      const bad = await api('/api/v1/auth/pin-login', 'POST', {
        tenantId,
        outletId,
        userId: waiterUserId,
        pin: '0000',
      });
      expect(bad.status).toBe(401);
    }

    // 6th attempt with valid PIN is locked out
    const locked = await api('/api/v1/auth/pin-login', 'POST', {
      tenantId,
      outletId,
      userId: waiterUserId,
      pin: '4321',
    });
    expect(locked.status).toBe(401);

    const logs = await ds.query(
      `SELECT action, metadata FROM audit_logs WHERE tenant_id = $1 AND resource_id = $2`,
      [tenantId, waiterUserId],
    );
    expect(logs.filter((l: any) => l.action === 'auth.pin_login_failed').length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(logs)).not.toContain('4321');
    expect(JSON.stringify(logs)).not.toContain('0000');
  });

  it('2. Executes order split, invalid-item transfer rollback, full transfer with KOT move, table merge, settlement & partial/full refunds', async () => {
    // Create order 1 on Table 1: 2 x 15000 + 5% excl = 31500
    const ord1Res = await api(
      '/api/v1/orders',
      'POST',
      {
        orderType: 'dine_in',
        tableId: table1Id,
        items: [{ itemId: itemAId, quantity: 2 }],
      },
      managerToken,
    );
    expect(ord1Res.status).toBe(201);
    const ord1Id = ord1Res.body.order.id;
    const ord1ItemId = ord1Res.body.items[0].id;
    expect(ord1Res.body.order.totalPaise).toBe(31500);

    // Send KOT on order 1
    const kot1 = await api(`/api/v1/orders/${ord1Id}/kot`, 'POST', {}, managerToken);
    expect(kot1.status).toBe(201);

    const path = '/api/v1/orders/' + ord1Id + '/collaborative';
    const read = (url: string) => api(url, 'GET', undefined, managerToken, { 'Accept-Encoding': 'gzip' });
    const pos = await read(path);
    const inspector = await read(path + '?view=inspector');
    expect(pos.status).toBe(200);
    expect(pos.body.order).toMatchObject({ id: ord1Id, totalPaise: 31500, version: expect.any(Number) });
    expect(pos.body.order).not.toHaveProperty('tenantId');
    expect(pos.body.items[0]).toMatchObject({ id: ord1ItemId, kotSentQty: 2, quantity: 2 });
    expect(pos.body.items[0]).not.toHaveProperty('orderId');
    expect(pos.body).not.toHaveProperty('kots');
    expect(inspector.body.kots).toHaveLength(1);
    expect(inspector.body.kots[0].items[0].quantity).toBe(2);
    expect(pos.body.activityCount).toBe(inspector.body.activities.length);
    expect(inspector.encoding).toBe('gzip');
    const floor = await read('/api/v1/tables/live');
    const picker = await read('/api/v1/tables/live?view=pos');
    const active = (response: typeof floor) => response.body.tables.find((t: any) => t.id === table1Id).activeOrder;
    expect(active(floor)).toMatchObject({ id: ord1Id, lineCount: 1, itemCount: 2, unsentKotCount: 0 });
    expect(active(picker)).not.toHaveProperty('items');
    expect(active(picker).totalPaise).toBe(31500);
    const ticket = inspector.body.kots[0];
    const print = (body: unknown) => api('/api/v1/kds/kots/' + ticket.id + '/reprint', 'POST', body, managerToken);
    const count = async () => (await ds.query('SELECT reprint_count FROM kots WHERE id = $1', [ticket.id]))[0].reprint_count;
    expect((await read('/api/v1/kds/printers')).body).toEqual([]);
    expect((await print({ width: 80 })).status).toBe(400);
    expect((await print({ mode: 'queue' })).status).toBe(400);
    expect(await count()).toBe(0);
    expect((await print({ mode: 'confirmed' })).status).toBe(201);
    expect(await count()).toBe(1);

    // Exercise the HTTP handlers against a real order with a recording spooler, never the host queue.
    const send = jest.fn().mockResolvedValue(undefined);
    process.env.KOT_PRINTER_ROUTES = JSON.stringify([{ tenantId, outletId, station: '*', format: 'tspl',
      queue: 'E2E', widthMm: 50.8, heightMm: 25.4, gapMm: 0, bills: true }]);
    const configured = new PrinterService({ send });
    process.env.KOT_PRINTER_ROUTES = '[]';
    const printers = app.get(PrinterService);
    const stubs = [
      jest.spyOn(printers, 'list').mockImplementation(configured.list.bind(configured)),
      jest.spyOn(printers, 'printBill').mockImplementation(configured.printBill.bind(configured)),
      jest.spyOn(printers, 'printKot').mockImplementation(configured.printKot.bind(configured)),
    ];
    try {
      expect((await read('/api/v1/kds/printers')).body[0]).toMatchObject({ bills: true, cols: 31 });
      expect((await print({ mode: 'queue' })).body).toEqual({ queued: true });
      expect(await count()).toBe(2);
      const body = { reference: 'ORD-5', lines: ['TAX INVOICE', 'Total Rs.50'] };
      const billPath = '/api/v1/kds/printers/bill';
      expect((await api(billPath, 'POST', body, waiterToken)).status).toBe(403);
      expect((await api(billPath, 'POST', body, managerToken)).body).toEqual({ queued: true });
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[0][1].toString()).toContain(ord1Res.body.order.orderNumber);
      expect(send.mock.calls[1][1].toString()).toContain('SIZE 2,1\r\nGAP 0,0');
      expect(send.mock.calls[1][1].toString()).toContain('Total Rs.50');
      send.mockRejectedValueOnce(new Error('Printer unavailable'));
      expect((await print({ mode: 'queue' })).status).toBe(503);
      expect(await count()).toBe(2);
    } finally {
      for (const stub of stubs) stub.mockRestore();
    }
    const updated = await api('/api/v1/kds/kots/' + ticket.id + '/status', 'PATCH', { status: 'preparing' }, managerToken);
    expect(updated.body).toMatchObject({ id: ticket.id, status: 'preparing', items: expect.any(Array) });
    expect(updated.body).not.toHaveProperty('tenantId');

    // Waiter forbidden from splitting bill
    const waiterSplit = await api(
      `/api/v1/orders/${ord1Id}/split`,
      'POST',
      { mode: 'by_person', peopleCount: 2 },
      waiterToken,
    );
    expect(waiterSplit.status).toBe(403);

    // Manager splits bill evenly
    const splitRes = await api(
      `/api/v1/orders/${ord1Id}/split`,
      'POST',
      { mode: 'by_person', peopleCount: 2 },
      managerToken,
    );
    expect(splitRes.status).toBe(201);
    expect(splitRes.body.shares).toEqual([15750, 15750]);

    // Invalid item transfer rolls back (400)
    const badTransfer = await api(
      `/api/v1/orders/${ord1Id}/transfer-items`,
      'POST',
      { targetTableId: table2Id, orderItemIds: ['00000000-0000-0000-0000-000000000099'] },
      managerToken,
    );
    expect(badTransfer.status).toBe(400);

    // Valid full transfer from T1 to T2
    const transferRes = await api(
      `/api/v1/orders/${ord1Id}/transfer-items`,
      'POST',
      { targetTableId: table2Id, orderItemIds: [ord1ItemId] },
      managerToken,
    );
    expect(transferRes.status).toBe(201);
    const ord2Id = transferRes.body.targetOrderId;

    // Verify source order voided, T1 freed, KOT moved to ord2Id, and ord2 total = 31500
    const [srcOrdDb] = await ds.query(`SELECT status, total_paise FROM orders WHERE id = $1`, [ord1Id]);
    const [t1Db] = await ds.query(`SELECT status, active_order_id FROM tables WHERE id = $1`, [table1Id]);
    const [tgtOrdDb] = await ds.query(`SELECT total_paise FROM orders WHERE id = $1`, [ord2Id]);
    const kotsOnOrd2 = await ds.query(`SELECT id FROM kots WHERE order_id = $1`, [ord2Id]);
    expect(srcOrdDb.status).toBe('void');
    expect(t1Db.status).toBe('free');
    expect(tgtOrdDb.total_paise).toBe(31500);
    expect(kotsOnOrd2.length).toBeGreaterThanOrEqual(1);

    // Create order 3 on Table 3: 1 x 20000 + 5% excl = 21000
    const ord3Res = await api(
      '/api/v1/orders',
      'POST',
      { orderType: 'dine_in', tableId: table3Id, items: [{ itemId: itemBId, quantity: 1 }] },
      managerToken,
    );
    expect(ord3Res.status).toBe(201);

    // Merge Table 3 -> Table 2
    const mergeRes = await api(
      '/api/v1/tables/merge',
      'POST',
      { sourceTableId: table3Id, targetTableId: table2Id },
      managerToken,
    );
    expect(mergeRes.status).toBe(201);

    const [mergedOrd2] = await ds.query(`SELECT total_paise FROM orders WHERE id = $1`, [ord2Id]);
    expect(mergedOrd2.total_paise).toBe(52500);

    // Settle order 2 via split payments (Cash 30000 + UPI 22500)
    const settleRes = await api(
      '/api/v1/payments/settle',
      'POST',
      {
        orderId: ord2Id,
        splits: [
          { method: 'cash', amountPaise: 30000, tenderedPaise: 30000 },
          { method: 'upi', amountPaise: 22500 },
        ],
      },
      managerToken,
    );
    expect(settleRes.status).toBe(201);

    const sales = await read('/api/v1/orders?view=report&includeItems=true&orderId=' + ord2Id);
    expect(sales.body[0]).toMatchObject({ id: ord2Id, totalPaise: 52500, status: 'settled' });
    expect(sales.body[0].items[0].itemId).toBeDefined();
    expect(sales.body[0].items[0]).not.toHaveProperty('orderId');
    const current = await read('/api/v1/payments/settlement?from=2000-01-01&to=2100-01-01');
    expect(current.body).toMatchObject({ byMethod: { cash: 30000, upi: 22500 }, countByMethod: { cash: 1, upi: 1 } });
    const previous = await read('/api/v1/payments/settlement?from=2000-01-01&to=2001-01-01');
    expect(previous.body.byMethod.cash).toBe(0);
    expect((await read('/api/v1/payments/settlement?from=bad')).status).toBe(400);
    expect((await read('/api/v1/payments/settlement')).body.totalNetPaise).toBe(52500);

    // Both Table 2 and merged Table 3 must be free
    const [t2After] = await ds.query(`SELECT status FROM tables WHERE id = $1`, [table2Id]);
    const [t3After] = await ds.query(`SELECT status, merged_into_table_id FROM tables WHERE id = $1`, [table3Id]);
    expect(t2After.status).toBe('free');
    expect(t3After.status).toBe('free');
    expect(t3After.merged_into_table_id).toBeNull();

    // Fetch payments for server-only order 2 & test partial + over + full refund
    const orderPays = await api(`/api/v1/payments/order/${ord2Id}`, 'GET', undefined, managerToken);
    expect(orderPays.status).toBe(200);
    const cashPayId = orderPays.body.find((p: any) => p.method === 'cash').id;

    const partRef = await api(`/api/v1/payments/${cashPayId}/refund`, 'POST', { amountPaise: 10000 }, managerToken);
    expect(partRef.status).toBe(201);
    expect(partRef.body.refundedPaise).toBe(10000);

    const overRef = await api(`/api/v1/payments/${cashPayId}/refund`, 'POST', { amountPaise: 25000 }, managerToken);
    expect(overRef.status).toBe(400);

    const [ordAfterRef] = await ds.query(`SELECT paid_paise FROM orders WHERE id = $1`, [ord2Id]);
    expect(ordAfterRef.paid_paise).toBe(42500);

    // Webhook without PAYMENT_WEBHOOK_SECRET fails safely (503)
    const prevSecret = process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    const whNoSecret = await api('/api/v1/payments/webhook', 'POST', {
      tenantId,
      providerRef: 'qr_1',
      eventId: 'evt_1',
      status: 'captured',
    });
    expect(whNoSecret.status).toBe(503);
    if (prevSecret !== undefined) process.env.PAYMENT_WEBHOOK_SECRET = prevSecret;
  });

  it('3. Persists Khata receivables in PostgreSQL, enforces idempotent collections/adjustments & reconciles against GL 1100', async () => {
    const khataOrdId = crypto.randomUUID();
    const createRec = await api(
      '/api/v1/accounting/receivables',
      'POST',
      {
        orderId: khataOrdId,
        orderNumber: 'ORD-KH-E2E',
        customerId: 'cust-e2e-1',
        customerName: 'E2E Khata Guest',
        amountPaise: 25000,
        idempotencyKey: `khata-e2e-${khataOrdId}`,
      },
      managerToken,
    );
    expect(createRec.status).toBe(201);
    const recId = createRec.body.id;

    // Duplicate create is idempotent
    const dupCreate = await api(
      '/api/v1/accounting/receivables',
      'POST',
      {
        orderId: khataOrdId,
        orderNumber: 'ORD-KH-E2E',
        customerId: 'cust-e2e-1',
        customerName: 'E2E Khata Guest',
        amountPaise: 25000,
        idempotencyKey: `khata-e2e-${khataOrdId}`,
      },
      managerToken,
    );
    expect(dupCreate.body.id).toBe(recId);

    // Partial collection (10000) + duplicate idempotency check + over-collection block
    const col1 = await api(
      `/api/v1/accounting/receivables/${recId}/collect`,
      'POST',
      { amountPaise: 10000, method: 'upi', idempotencyKey: `col-1-${recId}` },
      managerToken,
    );
    expect(col1.status).toBe(201);
    expect(col1.body.receivable.paidPaise).toBe(10000);
    expect(col1.body.receivable.status).toBe('partial');

    const dupCol1 = await api(
      `/api/v1/accounting/receivables/${recId}/collect`,
      'POST',
      { amountPaise: 10000, method: 'upi', idempotencyKey: `col-1-${recId}` },
      managerToken,
    );
    expect(dupCol1.body.deduplicated).toBe(true);
    expect(dupCol1.body.receivable.paidPaise).toBe(10000);

    const overCol = await api(
      `/api/v1/accounting/receivables/${recId}/collect`,
      'POST',
      { amountPaise: 20000, method: 'cash', idempotencyKey: `col-over-${recId}` },
      managerToken,
    );
    expect(overCol.status).toBe(400);

    // Partial refund adjustment (5000) reduces open due from 15000 to 10000
    const adjRes = await api(
      `/api/v1/accounting/receivables/order/${khataOrdId}/adjust`,
      'POST',
      { action: 'refund', refundPaise: 5000, reason: 'Partial return', idempotencyKey: `adj-${recId}` },
      managerToken,
    );
    expect(adjRes.status).toBe(201);
    expect(adjRes.body.adjusted).toBe(true);

    // Reconcile GL 1100 vs acc_receivables subledger in real PostgreSQL
    const reconRes = await api('/api/v1/accounting/receivables/reconcile', 'GET', undefined, managerToken);
    expect(reconRes.status).toBe(200);
    expect(reconRes.body.glBalancePaise).toBe(10000);
    expect(reconRes.body.subledgerDuePaise).toBe(10000);
    expect(reconRes.body.variancePaise).toBe(0);
    expect(reconRes.body.reconciled).toBe(true);
  });

  it('hydrates only the requested data and rejects unrelated outlet headers', async () => {
    const sync = await api('/api/v1/sync/hydrate?profile=register&outletId=' + outletId, 'GET', undefined, managerToken);
    expect(sync.status).toBe(200);
    expect(sync.body.scope).toEqual({ tenantId, outletId });
    for (const key of ['categories', 'menuItems', 'tables', 'onlineOrders', 'qrCodes']) {
      expect(sync.body).not.toHaveProperty(key);
    }
    const wrong = await api('/api/v1/menu/items', 'GET', undefined, managerToken, { 'X-Outlet-Id': crypto.randomUUID() });
    expect(wrong.status).toBe(403);
  });

  it('serves a live QR, places an order once, sends KOT and collects cash once', async () => {
    const admin = (path: string, method = 'GET', body?: unknown) => api('/api/v1/' + path, method, body, managerToken);
    const settings = await admin('online-menu/settings', 'PATCH', {
      onlineOrderingEnabled: true, qrOrderingEnabled: true, dineInEnabled: true,
      enabledPaymentMethods: ['cash_at_outlet'],
    });
    expect(settings.status).toBe(200);
    const qr = await admin('qr-codes', 'POST', { qrType: 'table_ordering', tableId: table1Id, label: 'Dining' });
    expect(qr.status).toBe(201);
    expect((await admin('qr-codes/tables', 'POST')).body.created).toBe(2);
    expect((await admin('qr-codes/tables', 'POST')).body.created).toBe(0);
    const scanPath = '/api/v1/public/qr/' + qr.body.qrToken;
    const scan = await api(scanPath);
    expect(scan.body).toMatchObject({ outletId, tableId: table1Id });
    const menu = await api('/api/v1/public/menu/' + outletId);
    expect(menu.body.items.map((item: any) => item.id)).toContain(itemAId);
    const input = {
      outletSlug: outletId, source: 'qr_menu', qrToken: qr.body.qrToken, orderType: 'dine_in',
      tableCode: scan.body.tableCode, paymentMethod: 'cash_at_outlet', customerName: 'Test Guest',
      customerPhone: '9876543210', idempotencyKey: crypto.randomUUID(), items: [{ itemId: itemAId, quantity: 1 }],
    };
    const placed = await api('/api/v1/public/orders', 'POST', input);
    expect(placed.body).toMatchObject({ onlineStatus: 'pending', totalPaise: 15800 });
    expect(placed.body).not.toHaveProperty('customerPhone');
    expect((await api('/api/v1/public/orders', 'POST', input)).body).toEqual(placed.body);
    const { orderId, trackingToken } = placed.body;
    const queue = await admin('online-orders');
    const row = queue.body.find((o: any) => o.orderId === orderId);
    const path = 'online-orders/' + row.id;
    const change = (status: string) => admin(path + '/status', 'POST', { status });
    for (const status of ['accepted', 'preparing', 'ready']) {
      expect((await change(status)).body.onlineStatus).toBe(status);
    }
    expect((await change('completed')).status).toBe(400);
    for (let n = 0; n < 2; n++) {
      expect((await admin(path + '/confirm-payment', 'POST')).body.paymentStatus).toBe('confirmed');
    }
    expect((await change('completed')).body.onlineStatus).toBe('completed');
    const track = await api('/api/v1/public/orders/' + orderId + '?token=' + trackingToken);
    expect(track.body).toMatchObject({ onlineStatus: 'completed', paymentStatus: 'confirmed', totalPaise: 15800 });
    expect(await ds.query('SELECT id FROM payments WHERE order_id = $1', [orderId])).toHaveLength(1);
    expect(await ds.query('SELECT id FROM kots WHERE order_id = $1', [orderId])).toHaveLength(1);
    const special = await admin('menu/items', 'POST', {
      name: 'Tea', categoryId: menu.body.categories[0].id, basePricePaise: 3000, gstMode: 'exclusive', gstRate: 5,
      variants: [{ name: 'Large', pricePaise: 4000, isDefault: true }],
      addons: [{ name: 'Ginger', groupName: 'Flavour', pricePaise: 1000, isRequired: true }],
    });
    expect(special.status).toBe(201);
    const tea = { itemId: special.body.item.id, quantity: 2, variantId: special.body.variants[0].id };
    const custom = { ...input, idempotencyKey: crypto.randomUUID(), items: [tea] };
    expect((await api('/api/v1/public/orders', 'POST', custom)).status).toBe(400);
    const withGinger = await api('/api/v1/public/orders', 'POST', {
      ...custom, items: [{ ...tea, addonIds: [special.body.addons[0].id], unitPricePaise: 1 }],
    });
    expect(withGinger.body.totalPaise).toBe(10500);
    const duplicateTable = await api('/api/v1/public/orders', 'POST', { ...input, idempotencyKey: crypto.randomUUID() });
    expect(duplicateTable.status).toBe(409);
    expect((await api('/api/v1/public/orders/' + withGinger.body.orderId + '/cancel', 'POST', {
      token: withGinger.body.trackingToken,
    })).body.onlineStatus).toBe('cancelled');
    await ds.query(`INSERT INTO coupons (tenant_id, outlet_id, code, discount_type, discount_value)
      VALUES ($1, $2, 'TEN', 'percent', 10)`, [tenantId, outletId]);
    const preview = await api('/api/v1/public/menu/' + outletId + '/coupon', 'POST', { code: 'ten', subtotalPaise: 15000 });
    expect(preview.body).toEqual({ code: 'TEN', discountPaise: 1500 });
    const discounted = { ...input, couponCode: 'TEN', idempotencyKey: crypto.randomUUID() };
    const second = await api('/api/v1/public/orders', 'POST', discounted);
    expect(second).toMatchObject({ status: 201, body: { totalPaise: 14200 } });
    expect((await api('/api/v1/public/orders', 'POST', discounted)).body.orderId).toBe(second.body.orderId);
    expect(await ds.query('SELECT used_count FROM coupons WHERE tenant_id = $1', [tenantId])).toEqual([{ used_count: 1 }]);
    const cancel = () => api('/api/v1/public/orders/' + second.body.orderId + '/cancel', 'POST', { token: second.body.trackingToken });
    expect((await api('/api/v1/public/orders/' + second.body.orderId + '/cancel', 'POST', { token: 'wrong' })).status).toBe(404);
    await admin('online-menu/settings', 'PATCH', { allowCancelBeforePreparing: false });
    expect((await cancel()).status).toBe(400);
    await admin('online-menu/settings', 'PATCH', { allowCancelBeforePreparing: true });
    const secondRow = (await admin('online-orders')).body.find((o: any) => o.orderId === second.body.orderId);
    expect((await admin('online-orders/' + secondRow.id + '/status', 'POST', { status: 'accepted' })).status).toBe(201);
    expect((await cancel()).body.onlineStatus).toBe('cancelled');
    expect(await ds.query('SELECT id FROM kots WHERE order_id = $1', [second.body.orderId])).toHaveLength(2);
    expect((await admin('qr-codes/' + qr.body.id, 'PATCH', { status: 'inactive' })).status).toBe(200);
    expect((await api(scanPath)).status).toBe(400);
  });

  it('uses the selected branch and transfers stock once across separate ingredient lists', async () => {
    const admin = (path: string, method = 'GET', body?: unknown, headers?: Record<string, string>) =>
      api('/api/v1/' + path, method, body, managerToken, headers);
    const brand = await admin('multi-outlet/brands', 'POST', { name: 'E2E Cafe' });
    expect(brand.status).toBe(201);
    const branch = await admin('outlets', 'POST', {
      name: 'Other cafe', code: 'OTHER', brandId: brand.body.id, city: 'Rajkot', outletType: 'cafe',
    });
    expect(branch.body).toMatchObject({ city: 'Rajkot', outletType: 'cafe', brandId: brand.body.id });
    const destinationOutletId = branch.body.id;
    const headers = { 'X-Outlet-Id': destinationOutletId };
    const other = await admin('menu/items', 'GET', undefined, headers);
    expect(other.body).toEqual([]);
    const denied = await api('/api/v1/menu/items', 'GET', undefined, waiterToken, headers);
    expect(denied.status).toBe(403);
    const dash = await admin('orders?includeItems=true&view=dashboard');
    expect(dash.body[0]).not.toHaveProperty('tenantId');
    const bill = dash.body.find((row: any) => row.items?.length);
    expect(bill.items[0]).not.toHaveProperty('tenantId');
    expect((await admin('orders/' + bill.id + '/status')).body).toEqual({
      id: bill.id, totalPaise: bill.totalPaise, paidPaise: bill.paidPaise, status: bill.status,
    });
    expect((await admin('orders/' + bill.id + '/status', 'GET', undefined, headers)).status).toBe(404);
    expect((await admin('orders?orderId=' + bill.id + '&includeItems=true')).body).toHaveLength(1);
    const terminal = await admin('multi-outlet/terminals', 'POST', { outletId, terminalCode: 'DESK', name: 'Front desk' });
    expect(terminal.status).toBe(201);
    const item = await admin('inventory/ingredients', 'POST', {
      name: 'Coffee', sku: 'E2E-COFFEE', unit: 'g', openingQty: 900, costPerUnitPaise: 20,
    });
    expect(item.status).toBe(201);
    const draft = await admin('multi-outlet/transfers', 'POST', {
      sourceOutletId: outletId, destinationOutletId,
      lines: [{ ingredientId: item.body.id, requestedQty: 250, dispatchedQty: 800 }],
    });
    expect(draft.body.status).toBe('draft');
    const step = (action: string) => admin('multi-outlet/transfers/' + draft.body.id + '/' + action, 'POST');
    expect((await step('submit')).status).toBe(201);
    expect((await step('approve')).status).toBe(201);
    const responses = await Promise.all([step('dispatch'), step('dispatch')]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 400]);
    expect((await step('receive')).body.status).toBe('received');
    expect((await step('reconcile')).body.status).toBe('reconciled');
    const balance = await admin('inventory/ingredients');
    expect(balance.body[0]).toMatchObject({ id: item.body.id, balance: 650 });
    const received = await admin('inventory/ingredients', 'GET', undefined, headers);
    expect(received.body[0]).toMatchObject({ name: 'Coffee', balance: 250, outletId: destinationOutletId });
    expect(received.body[0].id).not.toBe(item.body.id);
    const overview = await admin('multi-outlet/reports/consolidated');
    expect(overview.body).toMatchObject({ outletCount: 2, pendingTransfers: 0 });
    expect(overview.body.byOutlet.find((row: any) => row.outletId === destinationOutletId).orderCount).toBe(0);
  });

  it('replays stock sync without duplicating fractional movements and rolls back invalid batches', async () => {
    const id = crypto.randomUUID();
    const body = {
      outletId,
      ingredients: [{ id, name: 'Oil', sku: 'OIL', unit: 'l', reorderLevel: 2, costPerUnitPaise: 10000, isActive: true }],
      movements: [
        { id: crypto.randomUUID(), ingredientId: id, movementType: 'opening_stock', deltaQty: 10 },
        { id: crypto.randomUUID(), ingredientId: id, movementType: 'sale_consumption', deltaQty: -0.125 },
      ],
    };
    const sync = () => api('/api/v1/inventory/sync', 'POST', body, managerToken);
    expect((await api('/api/v1/inventory/sync', 'POST', body, waiterToken)).status).toBe(403);
    for (let retry = 0; retry < 2; retry++) {
      const result = await sync();
      expect(result.status).toBe(201);
      expect(result.body.find((i: any) => i.id === id).balance).toBe(9.875);
    }
    body.ingredients[0].name = 'Uncommitted';
    body.movements[0].ingredientId = crypto.randomUUID();
    expect((await sync()).status).toBe(400);
    expect(await ds.query('SELECT name FROM ingredients WHERE id = $1', [id])).toEqual([{ name: 'Oil' }]);
  });

  it('recalculates custom delivery items, discounts, GST and charges on offline create, retry and edit', async () => {
    const input = {
      clientOrderId: crypto.randomUUID(), orderType: 'delivery',
      discountType: 'flat', discountValue: 1000, serviceChargeRate: 10, deliveryChargePaise: 2000,
      items: [{ itemId: crypto.randomUUID(), customName: 'Special', customGstRate: 5, unitPricePaise: 10000, quantity: 2, itemDiscountPaise: 1000 }],
    };
    const create = () => api('/api/v1/orders/sync', 'POST', input, managerToken);
    const first = await create();
    expect(first.body.order).toMatchObject({ subtotalPaise: 20000, discountPaise: 2000, gstPaise: 900, serviceChargePaise: 1800, totalPaise: 22700 });
    const orderId = first.body.order.id;
    expect((await create()).body.order.id).toBe(orderId);
    const retry = await api('/api/v1/orders/sync?view=sync', 'POST', input, managerToken);
    expect(retry.body).toEqual({ order: { id: orderId, orderNumber: first.body.order.orderNumber } });
    const catalog = await api('/api/v1/menu/items', 'GET', undefined, managerToken);
    expect(catalog.body.find((i: any) => i.id === input.items[0].itemId)).toBeUndefined();
    input.items[0].quantity = 1;
    const edit = await api('/api/v1/orders/' + orderId + '/items', 'PATCH', { items: input.items }, managerToken);
    expect(edit.body.order).toMatchObject({ discountPaise: 2000, gstPaise: 400, serviceChargePaise: 800, totalPaise: 11200 });
    const send = jest.spyOn(app.get(PrinterService), 'printKot').mockResolvedValue({ queued: true });
    try {
      const url = '/api/v1/orders/' + orderId + '/kot?view=sync&print=1';
      const kot = await api(url, 'POST', {}, managerToken);
      expect(kot.body).toEqual({ kots: [{ id: expect.any(String), kitchenStation: expect.any(String) }] });
      const retry = await api(url, 'POST', {}, managerToken);
      expect(retry.body).toEqual({ kots: [] });
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][3]).toBe(false);
    } finally {
      send.mockRestore();
    }
    const payment = await api('/api/v1/payments/capture?view=sync', 'POST', {
      orderId, method: 'cash', amountPaise: 1200, idempotencyKey: crypto.randomUUID(),
    }, managerToken);
    expect(payment.body).toEqual({ payment: { id: expect.any(String) } });
    const balance = await api('/api/v1/payments/collect-cash-due?view=balance', 'POST', {
      orderId, amountPaise: 10000, tenderedPaise: 10000, idempotencyKey: crypto.randomUUID(),
    }, managerToken);
    expect(balance.body).toEqual({ order: {
      id: orderId, status: 'settled', paidPaise: 11200, totalPaise: 11200, roundOffPaise: expect.any(Number),
    } });
  });

  it('keeps menu data for each consumer and acknowledges only successful minimal writes', async () => {
    const read = (url: string) => api('/api/v1/menu/' + url, 'GET', undefined, managerToken);
    const staff = await api('/api/v1/staff', 'GET', undefined, managerToken);
    expect(staff.body[0]).toHaveProperty('role');
    expect(staff.body[0]).not.toHaveProperty('pinHash');
    expect(staff.body[0]).not.toHaveProperty('tenantId');
    const register = await read('items?view=register');
    const report = await read('items?view=report');
    const findItem = (response: typeof register) => response.body.find((item: any) => item.id === itemAId);
    expect(findItem(register)).toMatchObject({ variants: expect.any(Array), addons: expect.any(Array), basePricePaise: 15000 });
    expect(findItem(register)).not.toHaveProperty('tenantId');
    expect(findItem(report)).not.toHaveProperty('imageUrl');
    expect(findItem(report)).not.toHaveProperty('variants');
    expect(findItem(report).categoryId).toBe(findItem(register).categoryId);
    const save = (body: unknown) => api('/api/v1/menu/categories', 'POST', body, managerToken, { Prefer: 'return=minimal' });
    const category = { name: 'Minimal response test' };
    expect(await save(category)).toMatchObject({ status: 204, body: null, preference: 'return=minimal' });
    expect((await read('categories')).body).toContainEqual(expect.objectContaining(category));
    const invalid = await save({});
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toBeDefined();
    expect(invalid.preference).toBeNull();
  });

  it('routes waiter KOTs to the authenticated kitchen, including when a printer is offline', async () => {
    async function login(role: RoleName, phone: string) {
      const pin = '5621';
      const account = await api('/api/v1/staff', 'POST', { outletId, name: 'Kitchen test ' + role, role, phone, pin }, managerToken);
      expect(account.status).toBe(201);
      const result = await api('/api/v1/auth/phone-pin-login', 'POST', { phone, pin });
      expect(result.status).toBe(201);
      expect(result.body.user.role).toBe(role);
      return result.body.accessToken as string;
    }
    const chef = await login(RoleName.KITCHEN, '+919000002301');
    const waiter = await login(RoleName.WAITER, '+919000002302');
    const cashier = await login(RoleName.CASHIER, '+919000002303');
    const kds = '/api/v1/kds/kots';
    const [table] = await ds.query(
      "INSERT INTO tables (tenant_id,outlet_id,area_id,code,name,capacity) SELECT tenant_id,outlet_id,area_id,'T4','Table 4',4 FROM tables WHERE id=$1 RETURNING id",
      [table1Id],
    );
    const order = { orderType:'dine_in', tableId:table.id, items:[{ itemId:itemAId, quantity:2 },{ itemId:itemBId, quantity:1 }] };
    expect((await api('/api/v1/orders','POST',order,chef)).status).toBe(403);
    expect((await api(kds,'GET',undefined,waiter)).status).toBe(403);
    expect((await api(kds,'GET',undefined,cashier)).status).toBe(403);
    expect((await api(kds,'GET',undefined,chef,{'x-outlet-id':crypto.randomUUID()})).status).toBe(403);
    const created = await api('/api/v1/orders','POST',order,waiter);
    expect(created.status).toBe(201);
    const id = created.body.order.id;
    const url = '/api/v1/orders/' + id + '/kot?view=sync&print=1';
    expect((await api(url,'POST',{},chef)).status).toBe(403);
    const socket = new WebSocket(baseUrl.replace('http:', 'ws:') + '/socket.io/?EIO=4&transport=websocket');
    const events: string[] = [];
    const print = jest.spyOn(app.get(PrinterService),'printKot').mockImplementation(async ticket => {
      if (ticket.kitchenStation === 'curry') throw new Error('offline test');
      return { queued:true };
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.onmessage = ({ data }) => {
          const frame = String(data);
          if (frame.startsWith('0')) socket.send('40/ws/kds,' + JSON.stringify({token:chef,outletId}));
          if (frame.startsWith('40/ws/kds,')) resolve();
          if (frame.startsWith('44/ws/kds,')) reject(new Error('KDS login rejected'));
          if (frame.startsWith('42/ws/kds,')) events.push(JSON.parse(frame.slice('42/ws/kds,'.length))[0]);
        };
        socket.onerror = () => reject(new Error('KDS connection failed'));
      });
      const sent = await api(url,'POST',{},waiter);
      expect(sent.status).toBe(201);
      expect(sent.body.kots).toHaveLength(2);
      expect(sent.body.unprintedStations).toEqual(['curry']);
      expect((await api(url,'POST',{},waiter)).body.kots).toHaveLength(0);
      expect(print).toHaveBeenCalledTimes(2);
      expect(print).toHaveBeenCalledWith(expect.objectContaining({ kitchenStation:'tandoor',
        items: [expect.objectContaining({itemName:'E2E Paneer',quantity:2})] }), created.body.order.orderNumber, 'Table 4', false);
      const tickets = (await api(kds,'GET',undefined,chef)).body.filter((k:any) => k.orderNumber === created.body.order.orderNumber);
      expect(tickets).toHaveLength(2);
      expect(tickets.map((k:any) => k.status)).toEqual(['preparing','preparing']);
      const ticket = tickets[0];
      const path = kds + '/' + ticket.id;
      const status = (value:string, token = chef) => api(path + '/status','PATCH',{status:value},token);
      expect((await status('ready',waiter)).status).toBe(403);
      expect((await status('served')).status).toBe(400);
      expect((await api(path + '/strike/' + ticket.items[0].orderItemId,'PATCH',{},chef)).body.items[0].struckOff).toBe(true);
      expect((await status('ready')).body.status).toBe('ready');
      expect((await status('served')).body.status).toBe('served');
      expect((await api(path + '/recall','POST',{},chef)).body.status).toBe('preparing');
      const payment = { orderId:id, amountPaise:created.body.order.totalPaise, method:'cash', idempotencyKey:crypto.randomUUID() };
      expect((await api('/api/v1/payments/capture','POST',payment,chef)).status).toBe(403);
      expect((await api('/api/v1/payments/capture','POST',payment,waiter)).status).toBe(403);
      expect((await api('/api/v1/payments/capture','POST',payment,cashier)).status).toBe(201);
      const journal = (token:string) => api('/api/v1/payments/sale-journal','POST',{sourceId:id},token);
      expect((await journal(chef)).status).toBe(403);
      expect((await journal(waiter)).status).toBe(403);
      const first = await journal(cashier);
      expect(first.body).toEqual({ journal: { id:expect.any(String) } });
      expect((await journal(cashier)).body).toEqual(first.body);
      expect((await api('/api/v1/accounting/journals','POST',{},cashier)).status).toBe(403);
      expect(events.filter(e => e === 'kot.created')).toHaveLength(2);
      expect(events).toContain('kot.updated');
      expect(events).toContain('kot.recalled');
    } finally {
      socket.close();
      print.mockRestore();
    }
  }, 20000);
});
