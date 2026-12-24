import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/rasoios_test';
process.env.DATABASE_URL = TEST_DB_URL;
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret';

import { AppModule } from '../src/app.module';

describe('Accounting Journal Sync & COA Persistence (Real PostgreSQL)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let ownerToken: string;

  async function api(path: string, method = 'GET', body?: unknown, token?: string) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
    return { status: res.status, body: json };
  }

  beforeAll(async () => {
    const modRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modRef.createNestApplication();
    await app.listen(0);
    const addr = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const signup = await api('/api/v1/auth/signup', 'POST', {
      businessName: 'Acc Sync Bistro',
      ownerName: 'Acc Owner',
      ownerPhone: `+9196${Date.now().toString().slice(-8)}`,
      outletName: 'Main Outlet',
      outletCode: `ACC-${Date.now().toString().slice(-5)}`,
      ownerPin: '1234',
    });
    expect(signup.status).toBe(201);
    ownerToken = signup.body.tokens.accessToken;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('posts frontend-shaped manual journal and expense entries (acc-5999, acc-5101, acc-1300) idempotently to PostgreSQL', async () => {
    const manualRes = await api(
      '/api/v1/accounting/journals',
      'POST',
      {
        idempotencyKey: `e2e-manual-${Date.now()}`,
        sourceType: 'manual_journal',
        sourceId: 'e2e-manual-1',
        description: 'E2E misc adjustment',
        lines: [
          { accountId: 'acc-5999', accountCode: '5999', debitPaise: 25000, creditPaise: 0 },
          { accountId: 'acc-1002', accountCode: '1002', debitPaise: 0, creditPaise: 25000 },
        ],
      },
      ownerToken,
    );
    expect(manualRes.status).toBe(201);
    expect(manualRes.body.journal.totalDebitPaise).toBe(25000);
    expect(manualRes.body.journal.totalCreditPaise).toBe(25000);

    const expKey = `e2e-expense-${Date.now()}`;
    const expRes = await api(
      '/api/v1/accounting/journals',
      'POST',
      {
        outletId: 'default',
        idempotencyKey: expKey,
        sourceType: 'expense',
        sourceId: 'e2e-exp-1',
        description: 'E2E electricity bill',
        lines: [
          { accountId: 'acc-5101', debitPaise: 50000, creditPaise: 0 },
          { accountId: 'acc-1300', debitPaise: 9000, creditPaise: 0 },
          { accountId: 'acc-1002', debitPaise: 0, creditPaise: 59000 },
        ],
      },
      ownerToken,
    );
    expect(expRes.status).toBe(201);

    const dupRes = await api(
      '/api/v1/accounting/journals',
      'POST',
      {
        idempotencyKey: expKey,
        sourceType: 'expense',
        sourceId: 'e2e-exp-1',
        description: 'E2E electricity bill',
        lines: [
          { accountId: 'acc-5101', debitPaise: 50000, creditPaise: 0 },
          { accountId: 'acc-1300', debitPaise: 9000, creditPaise: 0 },
          { accountId: 'acc-1002', debitPaise: 0, creditPaise: 59000 },
        ],
      },
      ownerToken,
    );
    expect(dupRes.status).toBe(201);
    expect(dupRes.body.journal.id).toBe(expRes.body.journal.id);

    const tbRes = await api('/api/v1/accounting/reports/trial-balance', 'GET', undefined, ownerToken);
    expect(tbRes.status).toBe(200);
    expect(tbRes.body.balanced).toBe(true);
    expect(tbRes.body.totalDebitPaise).toBe(84000);
    expect(tbRes.body.totalCreditPaise).toBe(84000);
  });
});
