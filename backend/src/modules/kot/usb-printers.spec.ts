import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DataSource } from 'typeorm';
import { UsbPrinters, inferMedia, usbQueues } from './usb-printers';
import { PrinterService } from './printer.service';

describe('USB outlet printing', () => {
  const original = { ...process.env };
  let dir: string;
  const device = { id: 'usb1', queue: 'Counter', model: 'POS-80', ready: true,
    media: { format: 'escpos' as const, widthMm: 80 } };
  const send = jest.fn().mockResolvedValue(undefined);
  let usb: UsbPrinters;
  let service: PrinterService;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pos-usb-'));
    process.env.POS_PRINTER_DIR = dir;
    process.env.KOT_PRINTER_ROUTES = '[]';
    usb = new UsbPrinters({} as DataSource);
    jest.spyOn(usb, 'allowed').mockImplementation(async (t, o) => t === 't' && o === 'o');
    jest.spyOn(usb, 'devices').mockResolvedValue([device]);
    service = new PrinterService({ send }, usb);
    send.mockClear();
  });
  afterEach(async () => {
    process.env = { ...original };
    await rm(dir, { recursive: true, force: true });
  });

  it('detects paper only from supported profiles and preserves unknown labels for setup', () => {
    expect(inferMedia('EPSON TM-T88', 'PageSize=80mm')).toEqual(device.media);
    expect(inferMedia('POS-58', '')).toEqual({ format:'escpos', widthMm:58 });
    expect(inferMedia('HP LaserJet', 'media=iso_a4_210x297mm')).toEqual({ format:'text', widthMm:210 });
    expect(inferMedia('TSC TTP-244 Pro', 'PageSize=A4')).toBeUndefined();
    expect(inferMedia('Unknown', '')).toBeUndefined();
  });

  it('distinguishes a stale Linux queue, a paused queue and a reconnected USB printer', () => {
    const uri = 'usb://TSC/TTP-244%20Pro?serial=000001';
    const status = 'device for TTP-244-Pro: ' + uri;
    expect(usbQueues(status, [])[0].ready).toBe(false);
    expect(usbQueues(status + '\nprinter TTP-244-Pro disabled since today', [uri])[0].ready).toBe(false);
    expect(usbQueues(status, [uri])[0]).toMatchObject({ ready:true, model:'TSC TTP-244 Pro' });
    expect(usbQueues('', [uri])[0].queue).toBe('');
  });

  it('persists the first print locally, reuses the same device and blocks a replacement', async () => {
    expect(await service.available('t','o')).toMatchObject([{ queue:'Counter', bills:true }]);
    await service.printBill('t','o','A',['one']);
    expect(send).toHaveBeenCalledWith('Counter', expect.any(Buffer), true);
    expect(await usb.saved('t','o')).toMatchObject({ id: device.id });
    expect(await usb.saved('t','another')).toBeUndefined();
    const restarted = new PrinterService({ send }, usb);
    jest.mocked(usb.devices).mockResolvedValueOnce([{ ...device, id: 'other' }]);
    await expect(restarted.printBill('t','o','B',['two'])).rejects.toThrow('offline');
    await restarted.printBill('t','o','C',['three']);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not guess a printer for multiple devices or accept queue injection', async () => {
    jest.mocked(usb.devices).mockResolvedValue([device, { ...device, id:'second', queue:'Other' }]);
    expect(await service.available('t','o')).toEqual([]);
    await expect(service.configureUsb('t','o','-H', device.media)).rejects.toThrow();
    await expect(service.configureUsb('t','wrong',device.id, device.media)).rejects.toThrow();
    await expect(service.configureUsb('t','o',device.id, {format:'tspl',widthMm:20})).rejects.toThrow();
    await service.configureUsb('t','o',device.id,{format:'tspl',widthMm:50.8,heightMm:25.4,gapMm:0});
    await service.test('t','o','*');
    expect(send.mock.calls[0][1].toString()).toContain('SIZE 2,1\r\nGAP 0,0');
  });

  it('never submits offline or routes another outlet through a local USB device', async () => {
    jest.mocked(usb.devices).mockResolvedValue([{ ...device, ready:false }]);
    expect(await service.available('t','o')).toEqual([]);
    await expect(service.printBill('t','o','A',['one'])).rejects.toThrow();
    expect(await service.available('t','other')).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});
