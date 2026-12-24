import { KotEntity } from './entities/kot.entity';

export interface PrinterRoute {
  tenantId: string;
  outletId: string;
  station: string;
  queue: string;
  format: 'text' | 'escpos' | 'tspl';
  widthMm: number;
  autoPrint: boolean;
  bills?: boolean;
  heightMm?: number;
  gapMm?: number;
  dpi?: number;
}

export type Ticket = Pick<KotEntity, 'kotNumber' | 'kitchenStation' | 'isVoidKot' | 'items'>;

const inRange = (n: number, min: number, max: number) => Number.isFinite(n) && n >= min && n <= max && Number(n.toFixed(2)) === n;

// Only the deployment may allow printer destinations. Never accept queues, URLs or commands from a request.
export function readRoutes(config?: string): PrinterRoute[] {
  if (!config?.trim()) return [];
  const routes: PrinterRoute[] = JSON.parse(config);
  if (!Array.isArray(routes)) throw new Error('Expected an array of printer routes');
  const keys = new Set<string>();
  for (const r of routes) {
    if (!r || ![r.tenantId, r.outletId, r.station, r.queue].every(s => typeof s === 'string' && s.trim()) ||
        !(process.platform === 'win32' ? /^[\p{L}\p{N}_][\p{L}\p{N} _.()#-]{0,126}$/u : /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,126}$/).test(r.queue) ||
        !['text', 'escpos', 'tspl'].includes(r.format) ||
        (r.bills !== undefined && (typeof r.bills !== 'boolean' || (r.bills && r.station !== '*'))) ||
        !inRange(r.widthMm, 25, 216) || (r.autoPrint !== undefined && typeof r.autoPrint !== 'boolean') ||
        (r.format === 'escpos' && ![58, 72, 76, 80, 112].includes(r.widthMm)) ||
        (r.format === 'tspl' && (!inRange(r.heightMm ?? 0, 20, 500) ||
          !inRange(r.gapMm ?? 0, 0, 30) || ![203, 300].includes(r.dpi ?? 203)))) {
      throw new Error('Invalid printer route');
    }
    r.station = r.station.trim().toLowerCase();
    r.autoPrint ??= false;
    const key = JSON.stringify([r.tenantId, r.outletId, r.station]);
    if (keys.has(key)) throw new Error('Duplicate printer route');
    keys.add(key);
  }
  return routes;
}

function wrap(text: string, columns: number): string[] {
  const chars = Array.from(text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim());
  const lines: string[] = [];
  for (let i = 0; i < chars.length; i += columns) lines.push(chars.slice(i, i + columns).join(''));
  return lines;
}

type Media = Pick<PrinterRoute, 'format' | 'widthMm' | 'heightMm' | 'dpi' | 'gapMm'>;

export function columns(route: Media) {
  const dots = route.dpi === 300 ? 12 : 8;
  return route.format === 'tspl' ? Math.floor((route.widthMm - 4) * dots / 12) :
    new Map([[58, 32], [72, 42], [76, 44], [80, 48], [112, 64]]).get(route.widthMm) ?? Math.floor(route.widthMm / 2.5);
}

export function formatTicket(route: Media, ticket: Ticket, order: string, table: string | null): Buffer {
  const compact = route.format === 'tspl' && (route.heightMm ?? 0) < 40;
  const rule = '-'.repeat(columns(route));
  const ref = (ticket.isVoidKot ? 'VOID ' : '') + ticket.kotNumber;
  const lines = [
    ...(compact ? [] : [ticket.isVoidKot ? '*** VOID KOT ***' : 'KITCHEN ORDER TICKET', 'KOT: ' + ticket.kotNumber]),
    'Order: ' + order, 'Station: ' + ticket.kitchenStation.toUpperCase(),
    'Table: ' + (table || 'Takeout / Delivery'), rule,
    ...ticket.items.flatMap(item => [
      (item.isVoid ? '[VOID] ' : '') + item.quantity + 'x ' + item.itemName + (item.variantName ? ' (' + item.variantName + ')' : ''),
      ...(item.notes ? ['Note: ' + item.notes] : []),
    ]), ...(compact ? [] : [rule]),
  ];
  return formatDocument(route, 'KOT', ref, lines);
}

export function formatDocument(route: Media, kind: 'KOT' | 'BILL', reference: string, input: string[]): Buffer {
  const { format, widthMm, heightMm, gapMm = 0, dpi = 203 } = route;
  const dots = dpi === 300 ? 12 : 8;
  const cols = columns(route);
  const lines = input.flatMap(line => wrap(line.replace(/₹/g, 'Rs.').replace(/[–—]/g, '-').replace(/·/g, '/').replace(/\s/g, ' '), cols));
  if (!lines.length || lines.length > 300) throw new Error('Invalid number of print lines');
  if (format === 'text') return Buffer.from(lines.join('\n') + '\n');
  if (lines.some(line => /[^ -~]/.test(line))) {
    throw new Error('Use the system print dialog for multilingual tickets');
  }
  if (format === 'escpos') return Buffer.from('\x1b@' + lines.join('\n') + '\n\n\n\x1dVA\x03');
  // TSPL font 2 uses a 12 x 20 dot cell. Reserve the first line of every label for the KOT reference.
  if (!heightMm) throw new Error('Missing label height');
  const rows = Math.floor((heightMm - 4) * dots / 24) - 1;
  const pages = Math.ceil(lines.length / rows);
  if (rows < 1 || pages > 30) throw new Error('Ticket too long for this label size');
  const size = widthMm === 50.8 && heightMm === 25.4 ? 'SIZE 2,1' : 'SIZE ' + widthMm + ' mm,' + heightMm + ' mm';
  const commands = ['', size, gapMm ? 'GAP ' + gapMm + ' mm,0 mm' : 'GAP 0,0'];
  for (let page = 0; page < pages; page++) {
    const number = (page + 1) + '/' + pages;
    const prefix = (kind === 'KOT' && reference.startsWith('VOID') ? 'VOID ' : kind + ' ') + number + ' ';
    const header = prefix + reference.replace(/[^ -~]/g, ' ').slice(-(cols - prefix.length));
    const data = [header, ...lines.slice(page * rows, (page + 1) * rows)];
    commands.push('CLS');
    data.forEach((line, row) => {
      const safe = line.replace(/[\x00-\x1f\x7f"\\]/g, ' ');
      commands.push('TEXT ' + (2 * dots) + ',' + (2 * dots + row * 24) + ',"2",0,1,1,"' + safe + '"');
    });
    commands.push('PRINT 1,1');
  }
  return Buffer.from(commands.join('\r\n') + '\r\n');
}
