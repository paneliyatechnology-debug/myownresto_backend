import * as crypto from 'crypto';
import { DataSource } from 'typeorm';
import { runKhataBackfill } from '../src/database/backfill-khata';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/rasoios_test';

describe('Khata Dexie-to-PostgreSQL Backfill (Real PostgreSQL)', () => {
  let ds: DataSource;
  const tenantId = crypto.randomUUID();
  const outletId = crypto.randomUUID();

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: TEST_DB_URL });
    await ds.initialize();
  });

  afterAll(async () => {
    if (ds) {
      await ds.query(`DELETE FROM acc_receivable_transactions WHERE tenant_id = $1`, [tenantId]);
      await ds.query(`DELETE FROM acc_receivables WHERE tenant_id = $1`, [tenantId]);
      await ds.query(
        `DELETE FROM acc_journal_lines WHERE journal_id IN (SELECT id FROM acc_journal_entries WHERE tenant_id = $1)`,
        [tenantId],
      );
      await ds.query(`DELETE FROM acc_journal_entries WHERE tenant_id = $1`, [tenantId]);
      await ds.query(`DELETE FROM acc_accounts WHERE tenant_id = $1`, [tenantId]);
      await ds.destroy();
    }
  });

  it('supports dry-run, validates conflicts, backfills open/partial/paid idempotently, and reconciles GL 1100', async () => {
    const sample = [
      {
        invoiceNumber: 'KHATA-BF-OPEN-1',
        customerId: 'cust-1',
        customerName: 'Aarav',
        totalPaise: 30000,
        paidPaise: 0,
        status: 'open' as const,
      },
      {
        invoiceNumber: 'KHATA-BF-PARTIAL-1',
        customerId: 'cust-2',
        customerName: 'Diya',
        totalPaise: 50000,
        paidPaise: 20000,
        status: 'partial' as const,
      },
      {
        invoiceNumber: 'KHATA-BF-PAID-1',
        customerId: 'cust-3',
        customerName: 'Kabir',
        totalPaise: 40000,
        paidPaise: 40000,
        status: 'paid' as const,
      },
      {
        invoiceNumber: 'KHATA-BF-BAD-1',
        customerId: 'cust-4',
        customerName: 'Bad Overpaid',
        totalPaise: 10000,
        paidPaise: 15000,
        status: 'partial' as const,
      },
      {
        invoiceNumber: 'KHATA-BF-BAD-2',
        customerId: 'cust-5',
        customerName: 'Bad Status',
        totalPaise: 10000,
        paidPaise: 0,
        status: 'paid' as const,
      },
    ];

    // 1. Dry-run writes nothing
    const dry = await runKhataBackfill(ds, { tenantId, outletId, receivables: sample, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.inserted).toBe(3);
    expect(dry.skippedInvalid).toHaveLength(2);
    const rowsAfterDry = await ds.query(`SELECT id FROM acc_receivables WHERE tenant_id = $1`, [tenantId]);
    expect(rowsAfterDry).toHaveLength(0);

    // 2. Real backfill run
    const res1 = await runKhataBackfill(ds, { tenantId, outletId, receivables: sample, dryRun: false });
    expect(res1.inserted).toBe(3);
    expect(res1.duplicatesSkipped).toBe(0);
    expect(res1.skippedInvalid).toHaveLength(2);
    expect(res1.reconciliation.glBalancePaise).toBe(60000); // 30000 open + 30000 remaining on partial + 0 on paid
    expect(res1.reconciliation.subledgerDuePaise).toBe(60000);
    expect(res1.reconciliation.reconciled).toBe(true);

    // 3. Re-running with duplicate records is 100% idempotent
    const res2 = await runKhataBackfill(ds, { tenantId, outletId, receivables: sample, dryRun: false });
    expect(res2.inserted).toBe(0);
    expect(res2.duplicatesSkipped).toBe(3);
    expect(res2.reconciliation.glBalancePaise).toBe(60000);
    expect(res2.reconciliation.reconciled).toBe(true);
  });
});
