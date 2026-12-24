import { windowsDevices } from './windows-printers';
import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DataSource } from 'typeorm';
import { OutletEntity } from '../auth/entities/outlet.entity';
import { PrinterRoute, readRoutes } from './printer-route';

const run = promisify(execFile);
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const queuePattern = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,126}$/;
const usbPattern = /^usb:\/\/[a-zA-Z0-9%_.+-]+\/[a-zA-Z0-9%_.+-]+(?:\?[a-zA-Z0-9%_.+&=-]+)?$/i;
type Media = Pick<PrinterRoute,'format'|'widthMm'|'heightMm'|'gapMm'|'dpi'>;
export type Device = { id: string; queue: string; model: string; ready: boolean; media?: Media };
type Binding = { id: string; route: PrinterRoute };

export function inferMedia(model: string, options: string): Media | undefined {
  const paper = options.match(/(?:^|\s)(?:PageSize|media)=['"]?([^ '"\n]+)/i)?.[1] || '';
  if (/tsc|ttp[- ]?\d|zebra|dymo|label|barcode/i.test(model)) return;
  const receipt = /esc[ /_-]?pos|(?:^|\W)(?:xprinter|xp|pos|rp|gp)[ _-]?(58|80)\d*|epson.*tm[- ]?t/i;
  if (receipt.test(model)) {
    const mm = paper.match(/(?:^|\D)(58|80)(?:mm|x|$)/i)?.[1] ||
      model.match(/(?:xp|pos|rp|gp|xprinter)[ _-]?(58|80)/i)?.[1];
    if (mm) return { format: 'escpos', widthMm: Number(mm) };
    return;
  }
  if (/^(A4|iso_a4_210x297mm)$/i.test(paper)) return { format: 'text', widthMm: 210 };
}

export function usbQueues(status: string, connected: string[]) {
  const queues = new Map<string, string>();
  const unavailable = new Set<string>();
  for (const line of status.split('\n')) {
    const device = line.match(/^device for (\S+): (usb:\/\/\S+)/i);
    if (device && queuePattern.test(device[1])) queues.set(device[1], device[2]);
    const paused = line.match(/^printer (\S+) disabled|^(\S+) not accepting/i);
    if (paused) unavailable.add(paused[1] || paused[2]);
  }
  const entries = [...queues.entries()];
  for (const uri of new Set(connected)) {
    if (![...queues.values()].includes(uri)) entries.push(['', uri]);
  }
  return entries.map(([queue, uri]) => {
    let model = uri.split('?')[0].slice(6).replace('/', ' ');
    try { model = decodeURIComponent(model); } catch { /* keep encoded model */ }
    return { id: digest(uri + '\n' + queue), queue, model, uri,
      ready: connected.filter(s => s === uri).length === 1 && !unavailable.has(queue) };
  });
}

@Injectable()
export class UsbPrinters {
  constructor(private readonly db: DataSource) {}
  private readonly dir = process.env.POS_PRINTER_DIR || join(homedir(), '.config', 'myownresto', 'printers');
  private scan?: Promise<Device[]>;
  private last?: { key: string; time: number; uris: string[] };
  private readonly uris = new Map<string, string>();

  // A shared backend must be explicitly paired with the outlet physically hosting this USB bus.
  async allowed(tenant: string, outlet: string, routes: PrinterRoute[]) {
    if (process.env.NODE_ENV === 'test' || !['linux','win32'].includes(process.platform) || process.env.POS_USB_OUTLET_ID === 'off') return false;
    if (process.env.POS_USB_OUTLET_ID) {
      return process.env.POS_USB_OUTLET_ID === outlet && process.env.POS_USB_TENANT_ID === tenant;
    }
    if (routes.length) return routes.every(r => r.tenantId === tenant && r.outletId === outlet);
    const outlets = await this.db.getRepository(OutletEntity).find({ select: { id: true, tenantId: true }, take: 2 });
    return outlets.length === 1 && outlets[0].id === outlet && outlets[0].tenantId === tenant;
  }

  private async command(file: string, args: string[]) {
    const { stdout } = await run(file, args, { timeout: 5500, env: { ...process.env, LC_ALL: 'C' } });
    return stdout;
  }

  async devices(refresh = false) {
    if (refresh) this.last = undefined;
    if (!this.scan) this.scan = this.discover().finally(() => { this.scan = undefined; });
    try { return await this.scan; }
    catch { throw new ServiceUnavailableException('Cannot check USB printers. Check the local print service and driver.'); }
  }

  private async discover(): Promise<Device[]> {
    if (process.platform === 'win32') {
      const rows = await windowsDevices();
      return rows.map(({ queue, port, model, ready, paper }) => ({
        id: digest(JSON.stringify([port, queue, model])), queue, model, ready,
        media: inferMedia(model, 'PageSize=' + paper),
      }));
    }
    const key = (await readdir('/sys/bus/usb/devices').catch(() => [])).sort().join(',');
    const status = await this.command('lpstat', ['-v', '-p', '-a']).catch(async () => {
      // CUPS can return a non-zero status when no queues have been created yet.
      if (!(await this.command('lpstat', ['-r'])).includes('scheduler is running')) throw new Error();
      return '';
    });
    if (!this.last || this.last.key !== key || Date.now() - this.last.time > 10000) {
      const output = await this.command('lpinfo', ['--include-schemes', 'usb', '-v']);
      const uris = output.split('\n').flatMap(line => line.match(/^direct (usb:\/\/\S+)/i)?.[1] ?? []);
      this.last = { key, time: Date.now(), uris };
    }
    const entries = usbQueues(status, this.last.uris);
    this.uris.clear();
    return Promise.all(entries.map(async ({ uri, ...device }) => {
      this.uris.set(device.id, uri);
      const options = device.queue && device.ready
        ? await this.command('lpoptions', ['-p', device.queue]).catch(() => '') : '';
      return { ...device, media: inferMedia(device.model, options) };
    }));
  }

  private path(tenant: string, outlet: string) {
    return join(this.dir, digest(JSON.stringify([tenant, outlet])) + '.json');
  }

  async saved(tenant: string, outlet: string): Promise<Binding | undefined> {
    try {
      const binding: Binding = JSON.parse(await readFile(this.path(tenant, outlet), 'utf8'));
      const [route] = readRoutes(JSON.stringify([binding.route]));
      if (route.tenantId !== tenant || route.outletId !== outlet || route.station !== '*' || !binding.id) throw new Error();
      return { id: binding.id, route };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new ServiceUnavailableException('Check saved printer settings.');
    }
  }

  async bind(tenantId: string, outletId: string, device: Device, media: Media, autoPrint: boolean) {
    if (!device.ready || !media) throw new BadRequestException('Select a connected printer and paper size.');
    let { queue, id } = device;
    if (!queue && process.platform !== 'linux') throw new BadRequestException('Install a printer first.');
    const uri = this.uris.get(id);
    const { format, widthMm, heightMm, gapMm, dpi } = media;
    if (format === 'text' && widthMm !== 210) throw new BadRequestException('Select A4 for driver printing.');
    let route: PrinterRoute;
    try {
      [route] = readRoutes(JSON.stringify([{ tenantId, outletId, station: '*', bills: true, autoPrint,
        queue: queue || 'POS_' + id.slice(0, 16), format, widthMm, heightMm, gapMm, dpi }]));
    } catch { throw new BadRequestException('Check printer format and paper dimensions.'); }
    if (!queue) {
      if (format === 'text' || !uri || !usbPattern.test(uri)) throw new BadRequestException('Install the matching system printer driver first.');
      // Only use a URI returned by the local USB backend. Never accept destinations from a client.
      const installed = await this.command('lpstat', ['-v']).catch(() => '');
      if (installed.includes('device for ' + route.queue + ':')) throw new BadRequestException('Refresh the printer list first.');
      await this.command('lpadmin', ['-p', route.queue, '-E', '-v', uri, '-m', 'raw', '-o', 'printer-is-shared=false'])
        .catch(() => { throw new ServiceUnavailableException('USB detected. Add the printer in Linux Printers, then scan again.'); });
      id = digest(uri + '\n' + route.queue);
    }
    const path = this.path(tenantId, outletId);
    const temp = path + '.' + randomUUID();
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await writeFile(temp, JSON.stringify({ id, route }), { mode: 0o600, flag: 'wx' });
      await rename(temp, path);
    } catch { throw new ServiceUnavailableException('Could not save printer settings on this server.'); }
    return { id, route };
  }
}
