import {
  BadRequestException, ForbiddenException,
  ConflictException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Repository,
} from 'typeorm';
import { AuthModule } from '../auth/auth.module';
import { PermissionKey } from '../auth/constants/permissions.constant';
import {
  AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
} from '../auth/decorators/auth.decorators';
import { OrderEntity } from '../orders/entities/order.entity';
import { PaymentEntity } from '../payments/entities/payment.entity';

@Entity('expenses')
export class ExpenseEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar', length: 64 }) category!: string;
  @Column({ name: 'amount_paise', type: 'int' }) amountPaise!: number;
  @Column({ name: 'gst_paise', type: 'int', default: 0 }) gstPaise!: number;
  @Column({ name: 'payment_method', type: 'varchar', length: 16, default: 'cash' }) paymentMethod!: string;
  @Column({ type: 'text', nullable: true }) notes!: string | null;
  @Column({ name: 'expense_date', type: 'varchar', length: 10 }) expenseDate!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('staff_tasks')
export class StaffTaskEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar', length: 160 }) title!: string;
  @Column({ name: 'checklist_type', type: 'varchar', length: 32, default: 'opening' }) checklistType!: string;
  @Column({ name: 'assigned_to', type: 'uuid', nullable: true }) assignedTo!: string | null;
  @Column({ name: 'due_time', type: 'varchar', length: 16, nullable: true }) dueTime!: string | null;
  @Column({ name: 'is_completed', type: 'boolean', default: false }) isCompleted!: boolean;
  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true }) completedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Injectable()
export class ReportsService {
  constructor(
    @InjectRepository(OrderEntity) private readonly orderRepo: Repository<OrderEntity>,
    @InjectRepository(PaymentEntity) private readonly paymentRepo: Repository<PaymentEntity>,
    @InjectRepository(ExpenseEntity) private readonly expenseRepo: Repository<ExpenseEntity>,
    @InjectRepository(StaffTaskEntity) private readonly taskRepo: Repository<StaffTaskEntity>,
  ) {}

  gstSummary(user: AuthenticatedUser) {
    return this.orderRepo.createQueryBuilder('o')
      .select("COUNT(*) FILTER (WHERE o.status = 'settled')::int", 'orderCount')
      .addSelect("COUNT(*) FILTER (WHERE o.status = 'void')::int", 'voidCount')
      .addSelect("COALESCE(SUM(GREATEST(o.subtotalPaise - o.discountPaise, 0)) FILTER (WHERE o.status = 'settled'), 0)::float8", 'taxableSalesPaise')
      .addSelect("COALESCE(SUM(o.gstPaise) FILTER (WHERE o.status = 'settled'), 0)::float8", 'totalGstCollectedPaise')
      .addSelect("COALESCE(SUM(o.cgstPaise) FILTER (WHERE o.status = 'settled'), 0)::float8", 'cgstPaise')
      .addSelect("COALESCE(SUM(o.sgstPaise) FILTER (WHERE o.status = 'settled'), 0)::float8", 'sgstPaise')
      .addSelect("COALESCE(SUM(o.gstPaise) FILTER (WHERE o.status = 'void'), 0)::float8", 'voidedTaxReversalPaise')
      .where('o.tenantId = :tenantId AND o.outletId = :outletId AND o.paymentMode = :mode', {
        tenantId: user.tenantId, outletId: user.outletId, mode: 'live',
      }).getRawOne();
  }

  async getDashboardSummary(tenantId: string, outletId?: string) {
    const where = outletId ? { tenantId, outletId } : { tenantId };
    const [orders, payments, expenses] = await Promise.all([
      this.orderRepo.find({ where: { ...where, paymentMode: 'live' } }),
      this.paymentRepo.find({ where: { ...where, paymentMode: 'live' } }),
      this.expenseRepo.find({ where }),
    ]);

    const settledOrders = orders.filter((o) => o.paymentMode !== 'test' && o.status === 'settled');
    const voidOrders = orders.filter((o) => o.paymentMode !== 'test' && o.status === 'void');
    const grossSalesPaise = settledOrders.reduce((s, o) => s + o.totalPaise, 0);
    const totalGstPaise = settledOrders.reduce((s, o) => s + o.gstPaise, 0);
    const totalCgstPaise = settledOrders.reduce((s, o) => s + o.cgstPaise, 0);
    const totalSgstPaise = settledOrders.reduce((s, o) => s + o.sgstPaise, 0);
    const totalDiscountPaise = settledOrders.reduce((s, o) => s + o.discountPaise, 0);
    const totalExpensesPaise = expenses.reduce((s, e) => s + e.amountPaise, 0);

    const byPaymentMode: Record<string, number> = { cash: 0, upi: 0, card: 0, wallet: 0 };
    for (const p of payments) {
      if (p.paymentMode !== 'test' && p.provider !== 'razorpay_test' && p.status === 'captured') {
        byPaymentMode[p.method] = (byPaymentMode[p.method] ?? 0) + (p.amountPaise - p.refundedPaise);
      }
    }

    return {
      orderCount: settledOrders.length,
      voidCount: voidOrders.length,
      grossSalesPaise,
      avgOrderValuePaise: settledOrders.length ? Math.round(grossSalesPaise / settledOrders.length) : 0,
      totalGstPaise,
      totalCgstPaise,
      totalSgstPaise,
      totalDiscountPaise,
      totalExpensesPaise,
      netProfitPaise: grossSalesPaise - totalGstPaise - totalExpensesPaise,
      byPaymentMode,
    };
  }

  async addExpense(
    actor: AuthenticatedUser,
    body: { id?: string; category: string; amountPaise: number; gstPaise?: number; paymentMethod?: string; notes?: string; expenseDate?: string },
  ) {
    const { id, amountPaise, gstPaise = 0, paymentMethod = 'cash' } = body;
    const expenseDate = body.expenseDate ?? new Date().toISOString().slice(0, 10);
    if ((id !== undefined && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) ||
        !Number.isInteger(amountPaise) || amountPaise <= 0 || amountPaise > 2147483647 ||
        !Number.isInteger(gstPaise) || gstPaise < 0 || gstPaise >= amountPaise ||
        typeof body.category !== 'string' || !body.category.trim() || body.category.length > 64 ||
        !['cash','bank','upi','card','wallet'].includes(paymentMethod) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) || !Number.isFinite(Date.parse(expenseDate)) ||
        new Date(expenseDate).toISOString().slice(0,10) !== expenseDate) {
      throw new BadRequestException('Invalid expense details');
    }
    // amountPaise remains the gross outflow for existing summary consumers.
    const values = { tenantId: actor.tenantId, outletId: actor.outletId,
      category: body.category.trim(), amountPaise, gstPaise, paymentMethod, notes: body.notes ?? null, expenseDate };
    if (!id) return this.expenseRepo.save(this.expenseRepo.create(values));
    await this.expenseRepo.createQueryBuilder().insert().values({ ...values, id }).orIgnore().execute();
    const saved = await this.expenseRepo.findOneBy({ id, tenantId: actor.tenantId, outletId: actor.outletId });
    if (!saved || Object.entries(values).some(([key, value]) => saved[key as keyof ExpenseEntity] !== value)) {
      throw new ConflictException('Expense reference already in use');
    }
    return saved;
  }

  async listExpenses(tenantId: string, outletId: string) {
    return this.expenseRepo.find({
      select: ['id', 'category', 'amountPaise', 'gstPaise', 'paymentMethod', 'notes', 'expenseDate', 'createdAt'],
      where: { tenantId, outletId }, order: { createdAt: 'DESC' },
    });
  }

  async createTask(
    actor: AuthenticatedUser,
    body: { title: string; checklistType?: string; dueTime?: string; assignedTo?: string },
  ) {
    return this.taskRepo.save(
      this.taskRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        title: body.title,
        checklistType: body.checklistType || 'opening',
        dueTime: body.dueTime ?? null,
        assignedTo: body.assignedTo ?? null,
      }),
    );
  }

  async toggleTask(actor: AuthenticatedUser, id: string) {
    const task = await this.taskRepo.findOne({ where: { id, tenantId: actor.tenantId } });
    if (!task) throw new NotFoundException('Task not found');
    task.isCompleted = !task.isCompleted;
    task.completedAt = task.isCompleted ? new Date() : null;
    return this.taskRepo.save(task);
  }

  async listTasks(tenantId: string, outletId: string) {
    return this.taskRepo.find({ where: { tenantId, outletId }, order: { createdAt: 'DESC' } });
  }
}

@Controller('api/v1')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('reports/gst')
  gst(@CurrentUser() user: AuthenticatedUser) {
    return this.reportsService.gstSummary(user);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('reports/summary')
  summary(@CurrentUser() u: AuthenticatedUser, @Query('outletId') outletId?: string) {
    if (outletId && outletId !== u.outletId) throw new ForbiddenException('Select the outlet first');
    return this.reportsService.getDashboardSummary(u.tenantId, u.outletId);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Post('expenses')
  addExpense(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.reportsService.addExpense(u, body);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('expenses')
  listExpenses(@CurrentUser() u: AuthenticatedUser) {
    return this.reportsService.listExpenses(u.tenantId, u.outletId);
  }

  @Post('tasks')
  createTask(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.reportsService.createTask(u, body);
  }

  @Patch('tasks/:id/toggle')
  toggleTask(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    return this.reportsService.toggleTask(u, id);
  }

  @Get('tasks')
  listTasks(@CurrentUser() u: AuthenticatedUser, @Query('outletId') outletId?: string) {
    return this.reportsService.listTasks(u.tenantId, outletId ?? u.outletId);
  }
}

@Module({
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([OrderEntity, PaymentEntity, ExpenseEntity, StaffTaskEntity]),
  ],
  controllers: [ReportsController],
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
