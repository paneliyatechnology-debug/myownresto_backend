import {checkHours, readPolicy} from './booking-policy';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { TableEntity } from './entities/table.entity';

type Scope = { tenantId: string; outletId: string };
export const seatMinutes = 90;

// Lock first, then read conflicts in a fresh READ COMMITTED snapshot.
// A booking ending at the requested start is not an overlap.
export async function bookableTable(manager: EntityManager, scope: Scope, start: Date,
  guests: number, minutes = seatMinutes, preferred?: string, waitlistId?:string) {
  if (!Number.isInteger(guests) || guests < 1 || !Number.isInteger(minutes) || minutes < 15 ||
      !Number.isFinite(start.getTime())) throw new BadRequestException('Invalid booking time, duration or guest count');
  const policy = await readPolicy(manager,scope.outletId);
  checkHours(policy,start,minutes);
  const tables = await manager.find(TableEntity, {
    where: { tenantId: scope.tenantId, outletId: scope.outletId, ...(preferred ? { id: preferred } : {}) },
    order: { id: 'ASC' }, lock: { mode: 'pessimistic_write' },
  });
  const busy = await manager.query(`SELECT table_id FROM reservations
    WHERE tenant_id=$1 AND outlet_id=$2 AND status NOT IN ('cancelled','no_show','completed')
    AND reserved_at < $4 AND reserved_at + expected_duration_minutes * interval '1 minute' > $3`,
    [scope.tenantId, scope.outletId, start, new Date(start.getTime() + minutes * 60000)]);
  const blocked = new Set(busy.map((r: {table_id:string}) => r.table_id));
  if(start.getTime() < Date.now() + (policy?.slotMinutes ?? seatMinutes)*60000){
    const matches=await manager.query(`SELECT assigned_table_id FROM waitlist_entries
      WHERE tenant_id=$1 AND outlet_id=$2 AND status='notified' AND id IS DISTINCT FROM $3 AND assigned_table_id IS NOT NULL`,
      [scope.tenantId,scope.outletId,waitlistId ?? null]);
    for(const row of matches)blocked.add(row.assigned_table_id);
  }
  if (blocked.has(null)) throw new ConflictException('A previous booking needs a table assignment. Contact the outlet.');
  const near = start.getTime() < Date.now() + (policy?.slotMinutes ?? seatMinutes) * 60000;
  const match = tables.sort((a,b) => a.capacity - b.capacity).find(t =>
    t.capacity >= guests && !t.mergedIntoTableId && !blocked.has(t.id) &&
    (!near || (t.status === 'free' && !t.activeOrderId)));
  if (!match) throw new ConflictException('No suitable table available for this time. Choose another time or contact the outlet.');
  return match;
}

// Derive floor availability without creating an empty order or exposing guest identity.
export async function tableHolds(manager: EntityManager, scope: Scope, tableId?: string) {
  const rows: {table_id: string | null; guests: number | null}[] = await manager.query(`
    SELECT table_id, CASE WHEN status='seated' AND online_order_id IS NULL AND reserved_at <= now()
      THEN party_size END AS guests
    FROM reservations WHERE tenant_id=$1 AND outlet_id=$2
      AND ($3::uuid IS NULL OR table_id=$3 OR table_id IS NULL)
      AND status NOT IN ('cancelled','no_show','completed')
      AND reserved_at < now()+coalesce((select (booking_policy->>'slotMinutes')::int from online_menu_settings where outlet_id=$2),90)*interval '1 minute'
      AND reserved_at + expected_duration_minutes * interval '1 minute' > now()
    UNION ALL
    SELECT assigned_table_id, NULL FROM waitlist_entries WHERE tenant_id=$1 AND outlet_id=$2
      AND status='notified' AND assigned_table_id IS NOT NULL AND ($3 IS NULL OR assigned_table_id=$3)`,
    [scope.tenantId, scope.outletId, tableId ?? null]);
  const holds = new Map<string | null, number | null>();
  for (const row of rows) {
    // A seated party can still open its bill when the next reservation is approaching.
    holds.set(row.table_id, row.guests ?? holds.get(row.table_id) ?? null);
  }
  return holds;
}

export async function checkWalkIn(manager: EntityManager, table: TableEntity, staff = false) {
  const holds = await tableHolds(manager, table, table.id);
  const guests = holds.get(table.id);
  if (staff && guests) return guests;
  if (holds.size) throw new ConflictException('Table held. Check in the guest or choose another table.');
}
