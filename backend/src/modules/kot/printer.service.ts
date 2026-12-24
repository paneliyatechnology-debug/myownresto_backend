import { sendWindows } from './windows-printers';
import { UsbPrinters, type Device } from './usb-printers';
import { BadRequestException, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { KotEntity } from './entities/kot.entity';
import { columns, formatDocument, formatTicket, PrinterRoute, readRoutes, Ticket } from './printer-route';

export type PaperWidthMm = 58 | 72 | 76 | 80 | 112;

@Injectable()
export class CupsTransport {
  send(queue: string, payload: Buffer, raw: boolean): Promise<void> {
    if (process.platform === 'win32') return sendWindows(queue, payload, raw);
    return new Promise((resolve, reject) => {
      const job = spawn('lp', ['-d', queue, '-n', '1', '-t', 'POS ticket', ...(raw ? ['-o', 'raw'] : [])],
        { shell: false, timeout: 8000, stdio: ['pipe', 'ignore', 'ignore'] });
      job.once('error', reject);
      job.stdin.once('error', reject);
      job.once('close', code => code === 0 ? resolve() : reject(new Error('CUPS did not accept the job')));
      job.stdin.end(payload);
    });
  }
}

@Injectable()
export class PrinterService {
  private readonly routes: PrinterRoute[] = [];
  private invalid = false;

  constructor(@Optional() private readonly transport: CupsTransport = new CupsTransport(), @Optional() private readonly usb?: UsbPrinters) {
    try {
      this.routes = readRoutes(process.env.KOT_PRINTER_ROUTES);
    } catch {
      this.invalid = true;
      Logger.error('Invalid KOT_PRINTER_ROUTES. Server printing disabled.', 'PrinterService');
    }
  }

  list(tenantId: string, outletId: string) {
    if (this.invalid) throw new ServiceUnavailableException('Check server printer configuration');
    return this.routes.filter(r => r.tenantId === tenantId && r.outletId === outletId)
      .map(r => ({
        queue: r.queue, station: r.station, format: r.format, widthMm: r.widthMm, heightMm: r.heightMm,
        autoPrint: r.autoPrint, bills: r.bills ?? false, cols: columns(r),
      }));
  }

  private async enabled(tenant: string, outlet: string) {
    return !this.invalid && this.usb && await this.usb.allowed(tenant, outlet, this.routes);
  }

  private async resolve(tenant: string, outlet: string, printing = false) {
    const base = this.routes.filter(r => r.tenantId === tenant && r.outletId === outlet);
    if (!this.usb || !await this.enabled(tenant, outlet)) return { routes: base, devices: undefined };
    const saved = await this.usb.saved(tenant, outlet);
    const devices = await this.usb.devices().catch((error): Device[] => {
      if (base.length || saved || printing) throw error;
      return [];
    });
    let routes = base;
    let binding = saved;
    const ready = devices.filter(d => d.ready);
    if (!binding && !base.length && ready.length === 1) {
      const d = ready[0];
      if (d.ready && d.media && (d.queue || d.media.format !== 'text')) {
        if (printing) binding = await this.usb.bind(tenant, outlet, d, d.media, false);
        else routes = [{ tenantId: tenant, outletId: outlet, station: '*', bills: true, autoPrint: false,
          queue: d.queue || 'POS_' + d.id.slice(0,16), ...d.media }];
      }
    }
    if (binding) routes = [...base.filter(r => r.station !== '*'), binding.route];
    const offline = new Set<string>();
    for (const r of routes) {
      const device = devices.find(d => d.queue === r.queue);
      if (device && !device.ready) offline.add(r.queue);
      if (binding && r.station === '*' && binding.id !== device?.id && binding === saved) offline.add(r.queue);
    }
    return { routes, devices, offline };
  }

  async available(tenant: string, outlet: string) {
    const base = this.list(tenant, outlet);
    const result = await this.resolve(tenant, outlet);
    if (!result.devices) return base;
    return result.routes.map(r => ({
      station: r.station, queue: r.queue, format: r.format, widthMm: r.widthMm, heightMm: r.heightMm,
      gapMm: r.gapMm, dpi: r.dpi, autoPrint: r.autoPrint, bills: r.bills ?? false, cols: columns(r),
      offline: result.offline?.has(r.queue),
    }));
  }

  async usbSetup(tenant: string, outlet: string) {
    if (!this.usb || !await this.enabled(tenant, outlet)) return { enabled: false, devices: [] };
    return { enabled: true, devices: await this.usb.devices(true) };
  }

  async configureUsb(tenant: string, outlet: string, id: string, media: Pick<PrinterRoute,'format'|'widthMm'|'heightMm'|'gapMm'|'dpi'>) {
    if (!this.usb || !await this.enabled(tenant, outlet)) throw new BadRequestException('USB unavailable for this outlet.');
    const device = (await this.usb.devices()).find(d => d.id === id);
    if (!device) throw new BadRequestException('Printer changed. Scan again.');
    const auto = this.routes.find(r => r.tenantId === tenant && r.outletId === outlet && r.station === '*')?.autoPrint;
    await this.usb.bind(tenant, outlet, device, media, auto ?? false);
    return this.available(tenant, outlet);
  }

  private async route(tenant: string, outlet: string, station: string, automatic = false) {
    if (automatic && !this.routes.some(r => r.tenantId === tenant && r.outletId === outlet && r.autoPrint)) return;
    const { routes, offline } = await this.resolve(tenant, outlet, true);
    const route = routes.find(r => r.station === station.trim().toLowerCase()) ?? routes.find(r => r.station === '*');
    if (route && (!automatic || route.autoPrint) && offline?.has(route.queue)) {
      throw new ServiceUnavailableException(route.queue + ' is offline or paused. Reconnect it and check the print queue.');
    }
    return route;
  }

  formatKotEscPos(kot: Ticket, orderNumber: string, tableName: string | null, width: PaperWidthMm = 80) {
    return formatTicket({ format: 'escpos', widthMm: width }, kot, orderNumber, tableName);
  }

  async printKot(kot: Ticket & Pick<KotEntity, 'tenantId' | 'outletId'>, orderNumber: string,
    tableName: string | null, automatic = false) {
    const route = await this.route(kot.tenantId, kot.outletId, kot.kitchenStation, automatic);
    if (automatic && !route?.autoPrint) return { queued: false };
    if (!route) throw new BadRequestException('No server queue for this kitchen. Use system print.');
    let payload: Buffer;
    try {
      payload = formatTicket(route, kot, orderNumber, tableName);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Unable to format ticket');
    }
    return this.dispatch(route, payload);
  }

  async printBill(tenantId: string, outletId: string, reference: unknown, lines: unknown) {
    if (typeof reference !== 'string' || !reference.trim() || reference.length > 80 ||
        !Array.isArray(lines) || lines.length > 300 ||
        !lines.every(line => typeof line === 'string' && line.length <= 512)) {
      throw new BadRequestException('Invalid receipt');
    }
    const route = await this.route(tenantId, outletId, '*');
    if (!route?.bills) throw new BadRequestException('No bill queue configured for this outlet');
    let payload: Buffer;
    try {
      payload = formatDocument(route, 'BILL', reference, lines);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Unable to format bill');
    }
    return this.dispatch(route, payload);
  }

  private async dispatch(route: PrinterRoute, payload: Buffer) {
    try {
      await this.transport.send(route.queue, payload, route.format !== 'text');
    } catch {
      throw new ServiceUnavailableException('Print submission unconfirmed. Check the queue before retrying.');
    }
    return { queued: true };
  }

  async test(tenantId: string, outletId: string, station: string) {
    if (typeof station !== 'string' || !(await this.available(tenantId, outletId)).some(r => r.station === station)) {
      throw new BadRequestException('Select a configured kitchen printer');
    }
    return this.printKot({
      tenantId, outletId, kitchenStation: station, kotNumber: 'TEST', isVoidKot: false,
      items: [{ orderItemId: 'test', itemName: 'DO NOT PREPARE', isVoid: false, quantity: 1 }],
    }, 'TEST', 'TEST');
  }
}
