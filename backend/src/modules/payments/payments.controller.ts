import { ParseUUIDPipe, ForbiddenException, BadRequestException, Body, Controller, Get, Headers, Param, Post, Query } from '@nestjs/common';
import { PermissionKey } from '../auth/constants/permissions.constant';
import {
  AuthenticatedUser,
  CurrentUser,
  Public,
  RequirePermissions,
} from '../auth/decorators/auth.decorators';
import { PaymentMethod } from './entities/payment.entity';
import { PaymentsService } from './payments.service';
import { RazorpayAccountService } from './razorpay-account.service';

@Controller('api/v1/payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService, private readonly razorpayAccounts: RazorpayAccountService) {}

  @Get('display')
  outletDisplay(@CurrentUser() user:AuthenticatedUser) {
    return this.paymentsService.outletDisplay(user);
  }

  @Public()
  @Post('customer-display')
  display(@Body('key') key:string) {
    return this.paymentsService.customerDisplay(key);
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post('upi-qr/:id/done')
  finish(@CurrentUser() user:AuthenticatedUser,@Param('id',ParseUUIDPipe) id:string,@Body('key') key:string) {
    return this.paymentsService.finishDirect(user,id,key);
  }

  @Get('direct-upi')
  directSettings(@CurrentUser() user: AuthenticatedUser) { return this.paymentsService.directSettings(user); }

  @Post('direct-upi')
  saveDirect(@CurrentUser() user:AuthenticatedUser,@Body() body:{vpa:string;payee:string;enabled:boolean}) {
    return this.paymentsService.saveDirect(user,body);
  }

  @Post('direct-upi/:id/decision')
  decideDirect(@CurrentUser() user:AuthenticatedUser,@Param('id',ParseUUIDPipe) id:string,@Body() body:{approve:boolean;utr?:string}) {
    return this.paymentsService.decideDirect(user,id,body);
  }

  @Post('razorpay/settings/test-checkout')
  testCheckout(@CurrentUser() user:AuthenticatedUser,@Body() body:{amountPaise:number;razorpay_payment_id?:string;razorpay_order_id?:string;razorpay_signature?:string}) {
    return this.razorpayAccounts.testCheckout(user,body);
  }

  @Get('razorpay/settings')
  razorpaySettings(@CurrentUser() user: AuthenticatedUser) { return this.razorpayAccounts.status(user); }

  @Post('razorpay/settings')
  configureRazorpay(@CurrentUser() user: AuthenticatedUser, @Body() body: { keyId: string; keySecret: string; webhookSecret: string }) { return this.razorpayAccounts.connect(user, body); }

  @Post('razorpay/settings/test')
  testRazorpay(@CurrentUser() user: AuthenticatedUser) { return this.razorpayAccounts.test(user); }

  @Post('razorpay/settings/test-qr')
  previewQr(@CurrentUser() user: AuthenticatedUser, @Body('amountPaise') amount: number) {
    return this.razorpayAccounts.previewQr(user, amount);
  }

  @Post('razorpay/settings/test-qr/status')
  previewStatus(@CurrentUser() user:AuthenticatedUser,@Body() body:{amountPaise:number;linkId:string}) {
    return this.razorpayAccounts.previewQr(user,body?.amountPaise,body?.linkId ?? '');
  }

  @Post('razorpay/settings/enabled')
  enableRazorpay(@CurrentUser() user: AuthenticatedUser, @Body('enabled') enabled: boolean) {
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be a boolean');
    return this.razorpayAccounts.setEnabled(user, enabled);
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post('upi-qr')
  createUpiQr(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { orderId: string; amountPaise?: number; expectedVersion?:number; customerName?:string; customerPhone?:string },
  ) {
    if (!/^[0-9a-f-]{36}$/i.test(body?.orderId ?? "")) throw new BadRequestException("Invalid bill");
    return this.paymentsService.createDynamicUpiQr(user, body.orderId, body.amountPaise, body);
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Get('upi-qr/:id')
  qrState(@CurrentUser() user:AuthenticatedUser,@Param('id', ParseUUIDPipe) id:string) {
    return this.paymentsService.qrState(user,id);
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post('collect-cash-due')
  async collectCashDue(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      orderId: string;
      amountPaise: number;
      tenderedPaise: number;
      idempotencyKey: string;
      changeReturnedPaise?: number;
      allowPartial?: boolean;
      waiveShortfall?: boolean;
      expectedVersion?: number;
      expectedDuePaise?: number;
    },
    @Query('view') view?: string,
  ) {
    const result = await this.paymentsService.collectCashDue(user, body);
    if (view === 'sync') return { payment: { id: result.payment.id } };
    if (view === 'balance') {
      const { id, paidPaise, totalPaise, roundOffPaise, status } = result.order;
      return { order: { id, paidPaise, totalPaise, roundOffPaise, status } };
    }
    return result;
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Get('order/:orderId/cash-change')
  cashChangeHistory(@CurrentUser() user: AuthenticatedUser, @Param('orderId') orderId: string) { return this.paymentsService.cashChangeHistory(user, orderId); }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post(':paymentId/cash-change')
  returnCashChange(@CurrentUser() user: AuthenticatedUser, @Param('paymentId') paymentId: string, @Body() body: { amountPaise: number; idempotencyKey: string }) { return this.paymentsService.recordCashChange(user, paymentId, body.amountPaise, body.idempotencyKey); }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post('sale-journal')
  saleJournal(@CurrentUser() actor: AuthenticatedUser, @Body('sourceId') sourceId: unknown) {
    return this.paymentsService.syncSaleJournal(actor, sourceId);
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post('capture')
  async capture(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      orderId: string;
      method: PaymentMethod;
      amountPaise: number;
      tenderedPaise?: number;
      changeReturnedPaise?: number;
      changeAction?: 'returned' | 'pending' | 'wallet';
      terminalId?: string;
      idempotencyKey?: string;
    },
    @Query('view') view?: string,
  ) {
    const result = await this.paymentsService.capturePayment(user, body);
    return view === 'sync' ? { payment: { id: result.payment.id } } : result;
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post('settle')
  async settleSplits(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      orderId: string;
      expectedVersion?: number;
      splits: Array<{
        method: PaymentMethod;
        amountPaise: number;
        tenderedPaise?: number;
        terminalId?: string;
        idempotencyKey?: string;
      }>;
    },
    @Query('view') view?: string,
  ) {
    const result = await this.paymentsService.settleOrderSplits(user, body, view === 'sync');
    return view === 'sync' ? { payments: result.payments.map(({ id }) => ({ id })) } : result;
  }

  @Public()
  @Post('webhook')
  webhook(
    @Headers('x-webhook-signature') signature: string,
    @Body()
    body: {
      tenantId: string;
      providerRef: string;
      eventId: string;
      status: 'captured' | 'failed';
    },
  ) {
    return this.paymentsService.handleWebhook(
      JSON.stringify(body),
      signature || '',
      body,
    );
  }

  @RequirePermissions(PermissionKey.REFUND)
  @Post(':id/refund')
  refund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') paymentId: string,
    @Body('amountPaise') amountPaise?: number,
  ) {
    return this.paymentsService.refundPayment(user, paymentId, amountPaise);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('settlement')
  settlement(
    @CurrentUser() user: AuthenticatedUser,
    @Query('outletId') outletId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    if (outletId && outletId !== user.outletId) throw new ForbiddenException('Select the outlet first');
    return this.paymentsService.getSettlementReport(
      user.tenantId,
      outletId ?? user.outletId,
      from, to,
    );
  }

  @Get('order/:orderId')
  listOrderPayments(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orderId') orderId: string,
  ) {
    if (!user.permissions.some(p => ['settle_bill', 'view_reports', 'refund'].includes(p))) {
      throw new ForbiddenException('Payment access required');
    }
    return this.paymentsService.listOrderPayments(user.tenantId, orderId, user.outletId);
  }
}
