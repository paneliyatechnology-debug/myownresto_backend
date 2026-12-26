import { BadRequestException, Body, Controller, ForbiddenException, ParseUUIDPipe, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { PermissionKey } from '../auth/constants/permissions.constant';
import {
  AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
} from '../auth/decorators/auth.decorators';
import {
  AddOrderItemsDto,
  ApplyDiscountDto,
  CreateOrderDto,
  EditOrderItemDto,
  HoldOrderDto,
  MergeTablesDto,
  OpenTableOrderDto,
  SplitBillDto,
  TransferItemsDto,
  UpdateOrderItemsDto,
  VoidOrderDto,
  VoidRejectDto,
  VoidRequestDto,
} from './dto/orders.dto';
import { OrdersService } from './orders.service';

@Controller('api/v1')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get('tables')
  listTables(
    @CurrentUser() user: AuthenticatedUser,
    @Query('outletId') outletId?: string,
  ) {
    return this.ordersService.listTables(user.tenantId, outletId ?? user.outletId);
  }

  @Get('tables/live')
  listLiveTables(
    @CurrentUser() user: AuthenticatedUser,
    @Query('outletId') outletId?: string,
    @Query('view') view?: string,
  ) {
    return this.ordersService.listLiveTables(user.tenantId, outletId ?? user.outletId, view === 'pos');
  }

  @Post('tables/areas')
  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  createArea(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { name: string; outletId?: string },
  ) {
    return this.ordersService.createArea(user, body);
  }

  @Post('tables')
  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  createTable(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { areaId: string; code: string; name: string; capacity?: number; outletId?: string },
  ) {
    return this.ordersService.createTable(user, body);
  }

  @Delete('tables/:id')
  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  deleteTable(@CurrentUser() user: AuthenticatedUser, @Param('id') tableId: string) {
    return this.ordersService.deleteTable(user, tableId);
  }

  @Post('tables/merge')
  @RequirePermissions(PermissionKey.CREATE_ORDER)
  mergeTables(@CurrentUser() user: AuthenticatedUser, @Body() dto: MergeTablesDto) {
    return this.ordersService.mergeTables(user, dto);
  }

  @Patch('tables/:id/status')
  updateTableStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') tableId: string,
    @Body('status') status: 'free' | 'running' | 'billed',
  ) {
    return this.ordersService.updateTableStatus(user, tableId, status);
  }

  @Get('orders')
  listOrders(
    @CurrentUser() user: AuthenticatedUser,
    @Query('outletId') outletId?: string,
    @Query('limit') limit?: string,
    @Query('includeItems') includeItems?: string,
    @Query('view') view?: string,
    @Query('orderId', new ParseUUIDPipe({ optional: true })) orderId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('offset') offset?: string,
    @Query('customers') customers?: string,
  ) {
    if (outletId && outletId !== user.outletId) throw new ForbiddenException('Select the outlet first');
    const feature=view==='history'?'orders':view==='dashboard'?'home':view==='report'?'reports':null;
    if(feature && user.features && !user.features.includes(feature))throw new ForbiddenException('View unavailable on this plan');
    if(view==='history' && !user.permissions.some(key=>['settle_bill','view_reports'].includes(key)))
      throw new ForbiddenException('Order history access required');
    if(view==='dashboard' && !user.permissions.includes(PermissionKey.VIEW_REPORTS))
      throw new ForbiddenException('Dashboard access required');
    // Single-order POS reconciliation must not grant access to the whole ledger.
    if (!orderId && !feature && (!user.permissions.some(key => ['settle_bill', 'view_reports'].includes(key))
        || !user.features?.includes('orders'))) {
      throw new ForbiddenException('Order history access required');
    }
    const parsedLimit = limit ? Number(limit) : undefined;
    if (view === 'report' && !user.permissions.includes(PermissionKey.VIEW_REPORTS)) {
      throw new ForbiddenException('Report access required');
    }
    if (view === 'report' && (from || to) && !(Date.parse(from ?? '') <= Date.parse(to ?? ''))) {
      throw new BadRequestException('Invalid report range');
    }
    if ((view === 'history' || view === 'report') &&
        (offset !== undefined && (!Number.isSafeInteger(Number(offset)) || Number(offset) < 0))) {
      throw new BadRequestException('Invalid order offset');
    }
    return this.ordersService.listOrders(user.tenantId, outletId ?? user.outletId, {
      limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
      ...(view === 'report' ? { from, to, customers: customers === '1' } : {}),
      ...(view === 'report' || view === 'history' ? { offset: Number(offset || 0) } : {}),
      orderId, history: view === 'history', dashboard: view === 'dashboard', report: view === 'report',
      includeItems: includeItems === 'true' || includeItems === '1',
    });
  }

  @Get('orders/:id/status')
  orderStatus(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.ordersService.orderStatus(user, id);
  }

  @Get('orders/:id/items')
  listOrderItems(@CurrentUser() user: AuthenticatedUser, @Param('id') orderId: string) {
    return this.ordersService.listOrderItems(user.tenantId, orderId);
  }

  @Get('orders/:id/collaborative')
  getCollaborativeOrder(@CurrentUser() user: AuthenticatedUser, @Param('id') orderId: string, @Query('view') view?: string) {
    return this.ordersService.getCollaborativeOrder(user.tenantId, orderId, view === 'inspector');
  }

  @Get('orders/:id/activity')
  listOrderActivities(@CurrentUser() user: AuthenticatedUser, @Param('id') orderId: string) {
    return this.ordersService.listOrderActivities(user.tenantId, orderId);
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Post('orders/table/:tableId/open')
  openOrJoinTableOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('tableId') tableId: string,
    @Body() dto: OpenTableOrderDto,
  ) {
    return this.ordersService.openOrJoinTableOrder(user, tableId, dto);
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Post('orders/:id/items/add')
  addItemsToOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: AddOrderItemsDto,
  ) {
    return this.ordersService.addItemsToOrder(user, orderId, dto);
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Patch('orders/:id/items/:orderItemId')
  editOrderItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Param('orderItemId') orderItemId: string,
    @Body() dto: EditOrderItemDto,
  ) {
    return this.ordersService.editOrderItem(user, orderId, orderItemId, dto);
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Delete('orders/:id/items/:orderItemId')
  removeOrderItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Param('orderItemId') orderItemId: string,
    @Query('expectedVersion') expectedVersion?: string,
    @Query('reason') reason?: string,
  ) {
    const parsedVersion = expectedVersion ? Number(expectedVersion) : undefined;
    return this.ordersService.removeOrderItem(
      user,
      orderId,
      orderItemId,
      Number.isFinite(parsedVersion) ? parsedVersion : undefined,
      reason,
    );
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Post('orders')
  createOrder(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOrderDto) {
    return this.ordersService.createOrSyncOrder(user, dto);
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Post('orders/sync')
  async syncOfflineOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateOrderDto,
    @Query('view') view?: string,
  ) {
    const result = await this.ordersService.createOrSyncOrder(user, dto, 'live', view === 'sync');
    if (view === 'sync') {
      const { id, orderNumber, totalPaise } = result.order;
      return { order: { id, orderNumber, totalPaise } };
    }
    return result;
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Patch('orders/:id/items')
  async syncOrderItems(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: UpdateOrderItemsDto,
    @Query('view') view?: string,
  ) {
    const result = await this.ordersService.syncOrderItems(user, orderId, dto);
    return view === 'sync' ? { order: { id: result.order.id, orderNumber: result.order.orderNumber } } : result;
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Post('orders/:id/kot')
  async sendKot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Query('view') view?: string,
    @Body() guest?: { customerName?: string; customerPhone?: string },
    @Query('print') print?: string,
  ) {
    const result = await this.ordersService.sendKot(user, orderId, print === '1', guest);
    if (view !== 'sync') return result;
    return {
      kots: result.kots.map(({ id, kitchenStation }) => ({ id, kitchenStation })),
      unprintedStations: result.unprintedStations,
    };
  }

  @RequirePermissions(PermissionKey.GIVE_DISCOUNT)
  @Patch('orders/:id/discount')
  applyDiscount(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: ApplyDiscountDto,
  ) {
    return this.ordersService.applyDiscount(user, orderId, dto);
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post('orders/:id/bill')
  markBilled(@CurrentUser() user: AuthenticatedUser, @Param('id') orderId: string) {
    return this.ordersService.markBilled(user, orderId);
  }

  @RequirePermissions(PermissionKey.VOID_BILL)
  @Post('orders/:id/close-empty')
  closeEmpty(@CurrentUser() user: AuthenticatedUser, @Param('id') orderId: string) {
    return this.ordersService.closeEmptyOrder(user, orderId);
  }

  @RequirePermissions(PermissionKey.VOID_BILL)
  @Post('orders/:id/void')
  voidOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: VoidOrderDto,
  ) {
    return this.ordersService.voidOrder(user, orderId, dto.reason);
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Post('orders/:id/void-request')
  requestOrderVoid(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: VoidRequestDto,
  ) {
    return this.ordersService.requestOrderVoid(user, orderId, dto.reason);
  }

  @RequirePermissions(PermissionKey.VOID_BILL)
  @Post('orders/:id/void-approve')
  approveOrderVoid(@CurrentUser() user: AuthenticatedUser, @Param('id') orderId: string) {
    return this.ordersService.approveOrderVoid(user, orderId);
  }

  @RequirePermissions(PermissionKey.VOID_BILL)
  @Post('orders/:id/void-reject')
  rejectOrderVoid(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: VoidRejectDto,
  ) {
    return this.ordersService.rejectOrderVoid(user, orderId, dto.reason);
  }

  @RequirePermissions(PermissionKey.CREATE_ORDER)
  @Patch('orders/:id/hold')
  holdOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: HoldOrderDto,
  ) {
    return this.ordersService.holdOrder(user, orderId, dto.isHeld);
  }

  @RequirePermissions(PermissionKey.SETTLE_BILL)
  @Post('orders/:id/reprint')
  reprintBill(@CurrentUser() user: AuthenticatedUser, @Param('id') orderId: string) {
    return this.ordersService.reprintBill(user, orderId);
  }

  @Post('orders/:id/split')
  @RequirePermissions(PermissionKey.SETTLE_BILL)
  splitBill(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: SplitBillDto,
  ) {
    return this.ordersService.splitBill(user, orderId, dto);
  }

  @Post('orders/:id/transfer-items')
  @RequirePermissions(PermissionKey.CREATE_ORDER)
  transferItems(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') orderId: string,
    @Body() dto: TransferItemsDto,
  ) {
    return this.ordersService.transferItems(user, orderId, dto);
  }
}
