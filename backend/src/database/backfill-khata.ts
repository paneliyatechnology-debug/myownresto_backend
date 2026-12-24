import 'dotenv/config';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

export interface BackfillReceivableInput {
  id?: string;
  invoiceNumber: string;
  orderId?: string | null;
  customerId: string;
  customerName: string;
  totalPaise: number;
  paidPaise: number;
  dueDate?: string;
  status: 'open' | 'partial' | 'paid' | 'void';
  notes?: string | null;
}

export interface BackfillResult {
  dryRun: boolean;
  totalInput: number;
  inserted: number;
  duplicatesSkipped: number;
  skippedInvalid: Array<{ invoiceNumber: string; reason: string }>;
  reconciliation: {
    glBalancePaise: number;
    subledgerDuePaise: number;
    variancePaise: number;
    reconciled: boolean;
  };
}

function validateRecord(r: BackfillReceivableInput): string | null {
  if (!r || typeof r !== 'object') return 'Invalid record object';
  if (!r.invoiceNumber || !String(r.invoiceNumber).trim()) return 'Missing invoiceNumber';
  if (!r.customerId || !String(r.customerId).trim()) return 'Missing customerId';
  if (!r.customerName || !String(r.customerName).trim()) return 'Missing customerName';
  if (!Number.isInteger(r.totalPaise) || r.totalPaise < 0) return 'totalPaise must be non-negative integer';
  if (!Number.isInteger(r.paidPaise) || r.paidPaise < 0) return 'paidPaise must be non-negative integer';
  if (r.paidPaise > r.totalPaise) return 'paidPaise exceeds totalPaise';
  if (!['open', 'partial', 'paid', 'void'].includes(r.status)) return `Invalid status: ${r.status}`;
  if (r.status === 'paid' && r.paidPaise !== r.totalPaise) return 'Status is paid but paidPaise != totalPaise';
  if (r.status === 'open' && r.paidPaise > 0) return 'Status is open but paidPaise > 0';
  if (r.status === 'partial' && (r.paidPaise <= 0 || r.paidPaise >= r.totalPaise)) {
    return 'Status is partial but paidPaise is not strictly between 0 and totalPaise';
  }
  return null;
}

export async function runKhataBackfill(
  ds: DataSource,
  options: {
    tenantId: string;
    outletId: string;
    receivables: BackfillReceivableInput[];
    dryRun?: boolean;
  },
): Promise<BackfillResult> {
  const dryRun = Boolean(options.dryRun);
  const skippedInvalid: Array<{ invoiceNumber: string; reason: string }> = [];
  let inserted = 0;
  let duplicatesSkipped = 0;

  const validRecords: BackfillReceivableInput[] = [];
  for (const r of options.receivables) {
    const err = validateRecord(r);
    if (err) {
      skippedInvalid.push({ invoiceNumber: r?.invoiceNumber || '(unknown)', reason: err });
    } else {
      validRecords.push(r);
    }
  }

  if (dryRun) {
    for (const r of validRecords) {
      const idem = `khata-create:${r.invoiceNumber}`;
      const existing = await ds.query(
        `SELECT id FROM acc_receivables WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [options.tenantId, idem],
      );
      if (existing.length > 0) duplicatesSkipped += 1;
      else inserted += 1;
    }
  } else {
    await ds.transaction(async (manager) => {
      // Ensure 1100, 1002, 4001 accounts exist for tenant
      const accDefaults = [
        ['1002', 'Cash Drawer', 'asset'],
        ['1100', 'Accounts Receivable', 'asset'],
        ['4001', 'Food & Beverage Sales', 'revenue'],
      ] as const;
      const accMap = new Map<string, string>();
      for (const [code, name, category] of accDefaults) {
        const found = await manager.query(
          `SELECT id FROM acc_accounts WHERE tenant_id = $1 AND code = $2 LIMIT 1`,
          [options.tenantId, code],
        );
        if (found.length > 0) {
          accMap.set(code, found[0].id);
        } else {
          const [created] = await manager.query(
            `INSERT INTO acc_accounts (tenant_id, code, name, category) VALUES ($1, $2, $3, $4) RETURNING id`,
            [options.tenantId, code, name, category],
          );
          accMap.set(code, created.id);
        }
      }

      const postingDate = new Date().toISOString().slice(0, 10);

      for (const r of validRecords) {
        const idem = `khata-create:${r.invoiceNumber}`;
        const existing = await manager.query(
          `SELECT id FROM acc_receivables WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
          [options.tenantId, idem],
        );
        if (existing.length > 0) {
          duplicatesSkipped += 1;
          continue;
        }

        const dueDate = r.dueDate || postingDate;
        const [rec] = await manager.query(
          `INSERT INTO acc_receivables
            (tenant_id, outlet_id, order_id, customer_id, customer_name, invoice_number, total_paise, paid_paise, due_date, status, notes, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id`,
          [
            options.tenantId,
            options.outletId,
            r.orderId ?? null,
            r.customerId,
            r.customerName,
            r.invoiceNumber,
            r.totalPaise,
            r.paidPaise,
            dueDate,
            r.status,
            r.notes ?? 'Backfilled from Dexie',
            idem,
          ],
        );
        inserted += 1;

        if (r.status !== 'void' && r.totalPaise > 0) {
          const saleIdem = `khata-backfill-sale:${r.invoiceNumber}`;
          const saleDup = await manager.query(
            `SELECT id FROM acc_journal_entries WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
            [options.tenantId, saleIdem],
          );
          if (saleDup.length === 0) {
            const [je] = await manager.query(
              `INSERT INTO acc_journal_entries
                (tenant_id, outlet_id, entry_number, idempotency_key, posting_date, source_type, source_id, description, status, total_debit_paise, total_credit_paise)
               VALUES ($1, $2, $3, $4, $5, 'pos_sale', $6, $7, 'posted', $8, $8)
               RETURNING id`,
              [
                options.tenantId,
                options.outletId,
                `BK-${r.invoiceNumber.slice(-8)}`,
                saleIdem,
                postingDate,
                rec.id,
                `Backfill Khata sale ${r.invoiceNumber} (${r.customerName})`,
                r.totalPaise,
              ],
            );
            await manager.query(
              `INSERT INTO acc_journal_lines (journal_id, account_id, debit_paise, credit_paise)
               VALUES ($1, $2, $4, 0), ($1, $3, 0, $4)`,
              [je.id, accMap.get('1100'), accMap.get('4001'), r.totalPaise],
            );
          }

          if (r.paidPaise > 0) {
            const paidIdem = `khata-backfill-paid:${r.invoiceNumber}`;
            const paidDup = await manager.query(
              `SELECT id FROM acc_receivable_transactions WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
              [options.tenantId, paidIdem],
            );
            if (paidDup.length === 0) {
              const [jePay] = await manager.query(
                `INSERT INTO acc_journal_entries
                  (tenant_id, outlet_id, entry_number, idempotency_key, posting_date, source_type, source_id, description, status, total_debit_paise, total_credit_paise)
                 VALUES ($1, $2, $3, $4, $5, 'customer_receipt', $6, $7, 'posted', $8, $8)
                 RETURNING id`,
                [
                  options.tenantId,
                  options.outletId,
                  `BP-${r.invoiceNumber.slice(-8)}`,
                  paidIdem,
                  postingDate,
                  rec.id,
                  `Backfill Khata collection ${r.invoiceNumber}`,
                  r.paidPaise,
                ],
              );
              await manager.query(
                `INSERT INTO acc_journal_lines (journal_id, account_id, debit_paise, credit_paise)
                 VALUES ($1, $2, $4, 0), ($1, $3, 0, $4)`,
                [jePay.id, accMap.get('1002'), accMap.get('1100'), r.paidPaise],
              );
              await manager.query(
                `INSERT INTO acc_receivable_transactions
                  (tenant_id, outlet_id, receivable_id, type, method, amount_paise, reference, journal_id, idempotency_key)
                 VALUES ($1, $2, $3, 'collection', 'cash', $4, 'Dexie backfill', $5, $6)`,
                [options.tenantId, options.outletId, rec.id, r.paidPaise, jePay.id, paidIdem],
              );
            }
          }
        }
      }
    });
  }

  // Reconciliation check against GL 1100
  const [glRow] = await ds.query(
    `SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0)::int AS balance
     FROM acc_journal_lines l
     JOIN acc_journal_entries j ON j.id = l.journal_id
     JOIN acc_accounts a ON a.id = l.account_id
     WHERE j.tenant_id = $1 AND j.status = 'posted' AND a.code = '1100'`,
    [options.tenantId],
  );
  const [subRow] = await ds.query(
    `SELECT COALESCE(SUM(GREATEST(0, total_paise - paid_paise)), 0)::int AS due
     FROM acc_receivables
     WHERE tenant_id = $1 AND status <> 'void'`,
    [options.tenantId],
  );
  const glBalancePaise = Number(glRow?.balance ?? 0);
  const subledgerDuePaise = Number(subRow?.due ?? 0);

  return {
    dryRun,
    totalInput: options.receivables.length,
    inserted,
    duplicatesSkipped,
    skippedInvalid,
    reconciliation: {
      glBalancePaise,
      subledgerDuePaise,
      variancePaise: glBalancePaise - subledgerDuePaise,
      reconciled: glBalancePaise === subledgerDuePaise,
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag: string) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const file = getArg('--file');
  const tenantId = getArg('--tenantId');
  const outletId = getArg('--outletId');
  const dryRun = args.includes('--dry-run');

  if (!file || !tenantId || !outletId) {
    console.error('Usage: npm run backfill:khata -- --file <export.json> --tenantId <uuid> --outletId <uuid> [--dry-run]');
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const receivables: BackfillReceivableInput[] = Array.isArray(raw)
    ? raw
    : raw.receivables || raw.accReceivables || [];

  const ds = new DataSource({
    type: 'postgres',
    url: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/rasoios',
  });
  await ds.initialize();
  try {
    const result = await runKhataBackfill(ds, { tenantId, outletId, receivables, dryRun });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await ds.destroy();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
