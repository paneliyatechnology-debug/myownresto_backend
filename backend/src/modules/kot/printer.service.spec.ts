import { formatTicket, readRoutes } from './printer-route';
import { PrinterService } from './printer.service';

describe('PrinterService (ESC/POS 58mm & 80mm KOT)', () => {
  let service: PrinterService;

  const original = process.env.KOT_PRINTER_ROUTES;
  const send = jest.fn().mockResolvedValue(undefined);
  const route = { tenantId: 't-1', outletId: 'o-1', station: '*', queue: 'Kitchen', format: 'escpos', widthMm: 80 };
  const label = { ...route, station: 'bar', queue: 'Drinks', format: 'tspl', heightMm: 50, gapMm: 3, autoPrint: true };
  const ticket = { ...route, kitchenStation: 'BAR', kotNumber: 'KOT-2', items: [], isVoidKot: false };

  beforeEach(() => {
    send.mockClear();
    process.env.KOT_PRINTER_ROUTES = JSON.stringify([route, label]);
    service = new PrinterService({ send });
  });
  afterEach(() => {
    if (original === undefined) delete process.env.KOT_PRINTER_ROUTES;
    else process.env.KOT_PRINTER_ROUTES = original;
  });

  it('uses exact station before fallback and never prints to another outlet', async () => {
    await service.printKot(ticket, 'ord', 'T2', true);
    expect(send).toHaveBeenCalledWith('Drinks', expect.any(Buffer), true);
    expect(send.mock.calls[0][1].toString()).toContain('SIZE 80 mm,50 mm');
    await service.printKot({ ...ticket, kitchenStation: 'main' }, 'ord', 'T2', true);
    await service.printKot({ ...ticket, outletId: 'o-2' }, 'ord', null, true);
    await expect(service.printKot({ ...ticket, tenantId: 't-2' }, 'ord', null)).rejects.toThrow('No server queue');
    expect(send).toHaveBeenCalledTimes(1);
    expect(service.list('t-1', 'o-2')).toEqual([]);
  });

  it('does not silently retry a failed or ambiguous print on another printer', async () => {
    send.mockRejectedValueOnce(new Error('offline'));
    await expect(service.test('t-1', 'o-1', 'bar')).rejects.toThrow('unconfirmed');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate, invalid and unsafe routes', () => {
    expect(() => readRoutes(JSON.stringify([route, route]))).toThrow();
    for (const change of [{ queue: '-H' }, { queue: 'a/b' }, { heightMm: -3 }, { widthMm: 400 }, { autoPrint: 'false' }]) {
      expect(() => readRoutes(JSON.stringify([{ ...label, ...change }]))).toThrow();
    }
  });

  it('prints a single two-inch sample and separates receipt routing from KOT auto print', async () => {
    const r = { ...route, format: 'tspl', widthMm: 50.8, heightMm: 25.4, gapMm: 0, bills: true };
    process.env.KOT_PRINTER_ROUTES = JSON.stringify([r]);
    const printer = new PrinterService({ send });
    await printer.test('t-1', 'o-1', '*');
    const text = send.mock.calls[0][1].toString();
    expect(text).toContain('SIZE 2,1\r\nGAP 0,0');
    expect(text).toContain('DO NOT PREPARE');
    expect(text.match(/^PRINT 1,1/gm)).toHaveLength(1);
    await printer.printBill('t-1', 'o-1', 'ORD-25', [...Array(14).fill('1x Tea'), 'Total ₹140']);
    const bill = send.mock.calls[1][1].toString();
    expect(bill).toContain('BILL 3/3 ORD-25');
    expect(bill).toContain('Total Rs.140');
    await expect(printer.printBill('t-1', 'o-2', 'ORD-25', ['Test'])).rejects.toThrow();
    await expect(printer.printBill('t-1', 'o-1', 'ORD-25', [{}])).rejects.toThrow();
    await expect(service.printBill('t-1', 'o-1', 'ORD-25', ['Test'])).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('paginates label tickets and prevents note text from injecting commands', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      quantity: 1, orderItemId: String(i), isVoid: false, itemName: 'Dish' + i, notes: '"\r\nPRINT 99\x1b@',
    }));
    const text = formatTicket({ format: 'tspl', widthMm: 50, heightMm: 25 }, { ...ticket, items }, 'ord', 'T1').toString();
    expect(text).toContain('Dish5');
    expect(text.match(/^PRINT 1,1/gm)!.length).toBeGreaterThan(1);
    expect(text).not.toMatch(/^PRINT 99/m);
    expect(text).not.toContain('\x1b');
  });

  it('formats 58mm and 80mm ESC/POS KOTs and sends the selected format', async () => {
    const kot = {
      id: 'kot-1',
      tenantId: 't-1',
      outletId: 'o-1',
      orderId: 'ord-1',
      kotNumber: 'KOT-101',
      kitchenStation: 'tandoor',
      paymentMode: 'live' as const,
      status: 'new' as const,
      isVoidKot: false,
      reprintCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      items: [
        {
          orderItemId: 'oi-1',
          itemName: 'Paneer Tikka',
          variantName: 'Full',
          quantity: 2,
          notes: 'Less spicy',
          isVoid: false,
        },
      ],
    };

    const buf58 = service.formatKotEscPos(kot, 'ORD-101', 'Table 1', 58);
    expect(buf58.toString('utf8')).toContain('-'.repeat(32));
    expect(buf58.toString('utf8')).toContain('2x Paneer Tikka (Full)');

    await service.printKot(kot, 'ORD-101', 'Table 1');
    expect(send).toHaveBeenCalledWith('Kitchen', expect.any(Buffer), true);
    expect(send.mock.calls[0][1].toString()).toContain('-'.repeat(48));
  });

  it('includes VOID marker on cancelled-item KOTs', () => {
    const buf = service.formatKotEscPos(
      {
        kotNumber: 'VOID-102',
        kitchenStation: 'beverages',
        isVoidKot: true,
        items: [
          {
            orderItemId: 'oi-2',
            itemName: 'Masala Chai',
            quantity: 1,
            isVoid: true,
          },
        ],
      },
      'ORD-101',
      null,
      80,
    );
    const text = buf.toString('utf8');
    expect(text).toContain('*** VOID KOT ***');
    expect(text).toContain('[VOID] 1x Masala Chai');
  });
});
