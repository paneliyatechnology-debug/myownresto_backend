import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { PermissionKey } from '../auth/constants/permissions.constant';
import {
  AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
} from '../auth/decorators/auth.decorators';
import { KotStatus } from './entities/kot.entity';
import type { PrinterRoute } from './printer-route';
import { PrinterService } from './printer.service';
import { KotService } from './kot.service';

@Controller('api/v1/kds')
export class KotController {
  constructor(private readonly kotService: KotService, private readonly printers: PrinterService) {}

  @RequirePermissions(PermissionKey.UPDATE_KDS)
  @Get('kots')
  listKots(
    @CurrentUser() user: AuthenticatedUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.kotService.listKots(user.tenantId, user.outletId, from, to);
  }

  @RequirePermissions(PermissionKey.UPDATE_KDS)
  @Patch('kots/:id/status')
  async updateStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') kotId: string,
    @Body('status') status: KotStatus,
  ) {
    const ticket = await this.kotService.updateStatus(user, kotId, status);
    return { id: ticket.id, status: ticket.status, items: ticket.items };
  }

  @RequirePermissions(PermissionKey.UPDATE_KDS)
  @Patch('kots/:id/strike/:orderItemId')
  async strikeOffItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') kotId: string,
    @Param('orderItemId') orderItemId: string,
  ) {
    const ticket = await this.kotService.strikeOffItem(user, kotId, orderItemId);
    return { id: ticket.id, status: ticket.status, items: ticket.items };
  }

  @RequirePermissions(PermissionKey.UPDATE_KDS)
  @Post('kots/:id/recall')
  async recallKot(@CurrentUser() user: AuthenticatedUser, @Param('id') kotId: string) {
    const ticket = await this.kotService.recallKot(user, kotId);
    return { id: ticket.id, status: ticket.status, items: ticket.items };
  }

  @Get('printers')
  printersForOutlet(@CurrentUser() user: AuthenticatedUser) {
    return this.printers.available(user.tenantId, user.outletId);
  }

  @Get('printers/usb')
  @RequirePermissions(PermissionKey.MANAGE_DEVICES)
  usb(@CurrentUser() user: AuthenticatedUser) {
    return this.printers.usbSetup(user.tenantId, user.outletId);
  }

  @Post('printers/usb')
  @RequirePermissions(PermissionKey.MANAGE_DEVICES)
  configureUsb(@CurrentUser() user: AuthenticatedUser, @Body('id') id: string,
    @Body('media') media: Pick<PrinterRoute, 'format'|'widthMm'|'heightMm'|'gapMm'|'dpi'>) {
    return this.printers.configureUsb(user.tenantId, user.outletId, id, media);
  }

  @Post('printers/bill')
  @RequirePermissions(PermissionKey.SETTLE_BILL)
  printBill(
    @CurrentUser() user: AuthenticatedUser,
    @Body('reference') reference: unknown,
    @Body('lines') lines: unknown,
  ) {
    return this.printers.printBill(user.tenantId, user.outletId, reference, lines);
  }

  @Post('printers/test')
  @RequirePermissions(PermissionKey.MANAGE_DEVICES)
  testPrinter(@CurrentUser() user: AuthenticatedUser, @Body('station') station: string) {
    return this.printers.test(user.tenantId, user.outletId, station);
  }

  @RequirePermissions(PermissionKey.UPDATE_KDS)
  @Post('kots/:id/reprint')
  reprintKot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') kotId: string,
    @Body('mode') mode: string,
  ) {
    // Older previews POSTed a width before anyone clicked Print. Never dispatch those requests.
    if (mode !== 'queue' && mode !== 'confirmed') throw new BadRequestException('Select a print method');
    return this.kotService.reprintKot(user, kotId, mode);
  }
}
