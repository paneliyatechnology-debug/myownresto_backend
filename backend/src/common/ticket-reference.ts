import { randomBytes } from 'node:crypto';

// Short printable reference independent of clock resolution and server instance.
export function ticketReference(prefix: 'ORD' | 'KOT' | 'VOID'): string {
  return `${prefix}-${randomBytes(8).toString('hex').toUpperCase()}`;
}
