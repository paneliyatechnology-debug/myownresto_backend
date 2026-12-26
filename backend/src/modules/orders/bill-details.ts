import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { GstMode, GstRate } from '../../common/money.util';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { OrderItemEntity } from './entities/order-item.entity';
import { OrderEntity } from './entities/order.entity';
import { calculateOrderTotals } from './order-math.util';

export interface BillDetails {
  customerName?: string;
  customerPhone?: string;
  adjustments?: { discountPaise: number; serviceChargeRate: number };
}

export async function priceBill(manager: EntityManager, order: OrderEntity, actor: AuthenticatedUser) {
    const activeItems = await manager.find(OrderItemEntity, {
      where: { tenantId: actor.tenantId, orderId: order.id, isVoided: false },
      order: { createdAt: 'ASC' },
    });
    const totals = calculateOrderTotals(
      activeItems.map((i) => ({
        unitPricePaise: i.unitPricePaise,
        itemDiscountPaise: i.itemDiscountPaise,
        quantity: i.quantity,
        gstRate: i.gstRate as GstRate,
        gstMode: i.gstMode as GstMode,
        isVoided: i.isVoided,
      })),
      order.discountType,
      order.discountValue,
      order.serviceChargeRate,
      order.deliveryChargePaise,
    );
    for (let idx = 0; idx < activeItems.length; idx++) {
      const brk = totals.lineBreakups[idx];
      if (brk) {
        activeItems[idx].gstPaise = brk.gstPaise;
        activeItems[idx].totalPaise = brk.totalPaise;
        await manager.save(OrderItemEntity, activeItems[idx]);
      }
    }
    order.subtotalPaise = totals.subtotalPaise;
    order.discountPaise = totals.discountPaise;
    order.serviceChargePaise = totals.serviceChargePaise;
    order.gstPaise = totals.gstPaise;
    order.cgstPaise = totals.cgstPaise;
    order.sgstPaise = totals.sgstPaise;
    order.roundOffPaise = totals.roundOffPaise;
    order.totalPaise = totals.totalPaise;
    return activeItems;
}

// Called under the payment lock, only after replay and version checks.
export async function applyBillDetails(manager: EntityManager, order: OrderEntity, actor: AuthenticatedUser, details?: BillDetails) {
  if (!details) return;
  const { customerName, customerPhone, adjustments } = details;
  if (customerName !== undefined) {
    if (typeof customerName !== 'string' || customerName.length > 100) throw new BadRequestException('Invalid customer name');
    order.customerName = customerName.trim() || null;
  }
  if (customerPhone !== undefined) {
    if (typeof customerPhone !== 'string' || !/^(?:\+91)?\d{10}$/.test(customerPhone)) throw new BadRequestException('Invalid customer phone');
    order.customerPhone = customerPhone;
  }
  if (!adjustments) return;
  if (!actor.permissions.includes(PermissionKey.GIVE_DISCOUNT)) throw new ForbiddenException('Missing give_discount permission');
  const { discountPaise, serviceChargeRate } = adjustments;
  if (!Number.isSafeInteger(discountPaise) || discountPaise < 0 || discountPaise > order.subtotalPaise ||
      !Number.isInteger(serviceChargeRate) || serviceChargeRate < 0 || serviceChargeRate > 20) {
    throw new BadRequestException('Invalid bill adjustments');
  }
  if (order.paidPaise) throw new ConflictException('Cannot change a partially paid bill');
  order.discountType = 'flat';
  order.discountValue = discountPaise;
  order.serviceChargeRate = serviceChargeRate;
  await priceBill(manager, order, actor);
}
