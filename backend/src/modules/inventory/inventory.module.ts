import { MenuItemEntity } from '../menu/entities/menu-item.entity';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { Module } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  In,
  PrimaryGeneratedColumn,
  Repository,
  UpdateDateColumn,
} from 'typeorm';
import { OutletEntity } from '../auth/entities/outlet.entity';
import { assertPaise } from '../../common/money.util';
import { AuthModule } from '../auth/auth.module';
import { PermissionKey } from '../auth/constants/permissions.constant';
import {
  AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
} from '../auth/decorators/auth.decorators';

@Entity('cash_shifts')
export class CashShiftEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'cashier_id', type: 'uuid' }) cashierId!: string;
  @Column({ name: 'opening_paise', type: 'int', default: 0 }) openingPaise!: number;
  @Column({ name: 'cash_sales_paise', type: 'int', default: 0 }) cashSalesPaise!: number;
  @Column({ name: 'cash_in_paise', type: 'int', default: 0 }) cashInPaise!: number;
  @Column({ name: 'cash_out_paise', type: 'int', default: 0 }) cashOutPaise!: number;
  @Column({ name: 'expected_paise', type: 'int', default: 0 }) expectedPaise!: number;
  @Column({ name: 'actual_paise', type: 'int', nullable: true }) actualPaise!: number | null;
  @Column({ name: 'variance_paise', type: 'int', nullable: true }) variancePaise!: number | null;
  @Column({ type: 'varchar', length: 16, default: 'open' }) status!: 'open' | 'closed';
  @CreateDateColumn({ name: 'opened_at', type: 'timestamptz' }) openedAt!: Date;
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true }) closedAt!: Date | null;
}

@Entity('ingredients')
export class IngredientEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar', length: 120 }) name!: string;
  @Column({ type: 'varchar', length: 48, nullable: true }) sku!: string | null;
  @Column({ type: 'varchar', length: 16, default: 'g' }) unit!: string;
  @Column({ name: 'cost_per_unit_paise', type: 'int', default: 0 }) costPerUnitPaise!: number;
  @Column({ name: 'is_active', type: 'boolean', default: true }) isActive!: boolean;
  @Column({ name: 'reorder_level', type: 'int', default: 0 }) reorderLevel!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('stock_movements')
export class StockMovementEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Index() @Column({ name: 'ingredient_id', type: 'uuid' }) ingredientId!: string;
  @Column({ name: 'movement_type', type: 'varchar', length: 24 }) movementType!: string;
  @Column({
    name: 'delta_qty', type: 'numeric', precision: 20, scale: 6,
    transformer: { to: (n: number) => n, from: (n: string) => Number(n) },
  }) deltaQty!: number;
  @Column({ name: 'reference_id', type: 'varchar', length: 80, nullable: true }) referenceId!: string | null;
  @Column({ type: 'varchar', length: 200, nullable: true }) reason!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('recipes')
export class RecipeEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'item_id', type: 'uuid' }) itemId!: string;
  @Column({ name: 'portion_size', type: 'varchar', length: 40, default: '1 serving' }) portionSize!: string;
  @Column({ type: 'text', nullable: true }) instructions!: string | null;
  @Column({ type: 'jsonb', default: [] }) items!: Array<{ ingredientId: string; quantity: number; stockOnSettlement?: boolean }>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('suppliers')
export class SupplierEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar', length: 140 }) name!: string;
  @Column({ type: 'varchar', length: 20, nullable: true }) phone!: string | null;
  @Column({ type: 'varchar', length: 15, nullable: true }) gstin!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('purchase_orders')
export class PurchaseOrderEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'supplier_id', type: 'uuid' }) supplierId!: string;
  @Column({ name: 'po_number', type: 'varchar', length: 32 }) poNumber!: string;
  @Column({ type: 'varchar', length: 24, default: 'draft' }) status!: 'draft' | 'ordered' | 'received';
  @Column({ name: 'total_paise', type: 'int', default: 0 }) totalPaise!: number;
  @Column({ type: 'jsonb', default: [] }) items!: Array<{ ingredientId: string; quantity: number; unitCostPaise: number }>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveOutletId(actor: AuthenticatedUser, requestedOutletId?: string): string {
  return requestedOutletId && UUID_RE.test(requestedOutletId) ? requestedOutletId : actor.outletId;
}

@Injectable()
export class InventoryService {
  constructor(
    @InjectRepository(CashShiftEntity) private readonly shiftRepo: Repository<CashShiftEntity>,
    @InjectRepository(IngredientEntity) private readonly ingRepo: Repository<IngredientEntity>,
    @InjectRepository(StockMovementEntity) private readonly moveRepo: Repository<StockMovementEntity>,
    @InjectRepository(RecipeEntity) private readonly recipeRepo: Repository<RecipeEntity>,
    @InjectRepository(SupplierEntity) private readonly supplierRepo: Repository<SupplierEntity>,
    @InjectRepository(PurchaseOrderEntity) private readonly poRepo: Repository<PurchaseOrderEntity>,
  ) {}

  async openShift(actor: AuthenticatedUser, openingPaise: number, requestedOutletId?: string) {
    assertPaise(openingPaise, 'openingPaise');
    const outletId = resolveOutletId(actor, requestedOutletId);
    const existingOpen = await this.shiftRepo.findOne({
      where: { tenantId: actor.tenantId, outletId, status: 'open' },
    });
    if (existingOpen) {
      throw new BadRequestException('An open cash shift already exists for this outlet. Close it before opening a new shift.');
    }
    return this.shiftRepo.save(
      this.shiftRepo.create({
        tenantId: actor.tenantId,
        outletId,
        cashierId: actor.userId,
        openingPaise,
        expectedPaise: openingPaise,
        status: 'open',
      }),
    );
  }

  async recordShiftCashMovement(
    actor: AuthenticatedUser,
    shiftId: string,
    type: 'cash_in' | 'cash_out',
    amountPaise: number,
  ) {
    assertPaise(amountPaise, 'amountPaise');
    if (amountPaise <= 0) {
      throw new BadRequestException('amountPaise must be greater than zero');
    }
    const shift = await this.shiftRepo.findOne({ where: { id: shiftId, tenantId: actor.tenantId } });
    if (!shift) throw new NotFoundException('Shift not found');
    if (shift.status !== 'open') throw new BadRequestException('Cannot add cash movement to a closed shift');
    if (type === 'cash_in') {
      shift.cashInPaise += amountPaise;
    } else {
      shift.cashOutPaise += amountPaise;
    }
    shift.expectedPaise = shift.openingPaise + shift.cashSalesPaise + shift.cashInPaise - shift.cashOutPaise;
    return this.shiftRepo.save(shift);
  }

  async closeShift(actor: AuthenticatedUser, shiftId: string, actualPaise: number) {
    assertPaise(actualPaise, 'actualPaise');
    const shift = await this.shiftRepo.findOne({ where: { id: shiftId, tenantId: actor.tenantId } });
    if (!shift) throw new NotFoundException('Shift not found');
    if (shift.status === 'closed') throw new BadRequestException('Shift is already closed');
    const expected = shift.openingPaise + shift.cashSalesPaise + shift.cashInPaise - shift.cashOutPaise;
    shift.expectedPaise = expected;
    shift.actualPaise = actualPaise;
    shift.variancePaise = actualPaise - expected;
    shift.status = 'closed';
    shift.closedAt = new Date();
    return this.shiftRepo.save(shift);
  }

  async listShifts(tenantId: string, outletId: string) {
    return this.shiftRepo.find({
      select: ['id', 'outletId', 'openingPaise', 'cashSalesPaise', 'cashInPaise', 'cashOutPaise',
        'expectedPaise', 'actualPaise', 'variancePaise', 'status', 'openedAt', 'closedAt'],
      where: { tenantId, outletId }, order: { openedAt: 'DESC' }, take: 30,
    });
  }

  async createIngredient(
    actor: AuthenticatedUser,
    body: { outletId?: string; name: string; sku?: string; unit?: string; costPerUnitPaise: number; reorderLevel?: number; openingQty?: number },
  ) {
    assertPaise(body.costPerUnitPaise, 'costPerUnitPaise');
    const outletId = resolveOutletId(actor, body.outletId);
    const ing = await this.ingRepo.save(
      this.ingRepo.create({
        tenantId: actor.tenantId,
        outletId,
        name: body.name,
        sku: body.sku ?? null,
        unit: body.unit || 'g',
        costPerUnitPaise: body.costPerUnitPaise,
        reorderLevel: body.reorderLevel ?? 0,
      }),
    );
    if (body.openingQty && body.openingQty > 0) {
      await this.recordMovement(actor, {
        outletId,
        ingredientId: ing.id,
        movementType: 'opening_stock',
        deltaQty: body.openingQty,
        reason: 'Initial opening stock',
      });
    }
    return ing;
  }

  async recordMovement(
    actor: AuthenticatedUser,
    body: { outletId?: string; ingredientId: string; movementType: string; deltaQty: number; reason?: string; referenceId?: string },
  ) {
    const outletId = resolveOutletId(actor, body.outletId);
    return this.moveRepo.save(
      this.moveRepo.create({
        tenantId: actor.tenantId,
        outletId,
        ingredientId: body.ingredientId,
        movementType: body.movementType,
        deltaQty: body.deltaQty,
        reason: body.reason ?? null,
        referenceId: body.referenceId ?? null,
      }),
    );
  }

  async syncStock(actor: AuthenticatedUser, body: {
    outletId: string;
    ingredients: Array<Pick<IngredientEntity, 'id' | 'name' | 'unit' | 'sku' | 'reorderLevel' | 'costPerUnitPaise' | 'isActive'>>;
    movements: Array<Pick<StockMovementEntity, 'id' | 'ingredientId' | 'movementType' | 'deltaQty' | 'referenceId' | 'reason'>>;
  }, minimal = false) {
    const { outletId, tenantId } = actor;
    if (body?.outletId !== outletId || !Array.isArray(body.ingredients) || !Array.isArray(body.movements)
      || body.ingredients.length > 500 || body.movements.length > 1000) {
      throw new BadRequestException('Invalid inventory batch or outlet');
    }
    await this.ingRepo.manager.transaction(async (manager) => {
      const scope = { tenantId, outletId };
      const outlet = await manager.findOne(OutletEntity, {
        where: { tenantId, id: outletId, isActive: true }, lock: { mode: 'pessimistic_write' },
      });
      if (!outlet) throw new NotFoundException('Outlet not found');
      const rows = body.ingredients.map((row) => {
        if (!row || !UUID_RE.test(row.id) || typeof row.name !== 'string' || !row.name.trim() || row.name.length > 120 ||
          typeof row.unit !== 'string' || !row.unit.trim() || row.unit.length > 16 || typeof row.sku !== 'string' ||
          !row.sku.trim() || row.sku.length > 48 || !Number.isSafeInteger(row.reorderLevel) || row.reorderLevel < 0 ||
          !Number.isSafeInteger(row.costPerUnitPaise) || row.costPerUnitPaise < 0 || typeof row.isActive !== 'boolean') {
          throw new BadRequestException('Invalid stock item');
        }
        const sku = row.sku.trim().toUpperCase();
        return { id: row.id.toLowerCase(), name: row.name.trim(), sku, unit: row.unit,
          reorderLevel: row.reorderLevel, costPerUnitPaise: row.costPerUnitPaise, isActive: row.isActive };
      });
      if (rows.length) {
        // The outlet lock serializes batches. Validate changes in request order before writing.
        const existing = await manager.find(IngredientEntity, {
          select: ['id', 'sku', 'tenantId', 'outletId'],
          where: [{ id: In(rows.map(r => r.id)) }, { ...scope, sku: In(rows.map(r => r.sku)) }],
        });
        const byId = new Map(existing.map(r => [r.id, r]));
        const owners = new Map(existing.filter(r => r.tenantId === tenantId && r.outletId === outletId)
          .map(r => [r.sku, r.id]));
        const changes = new Map<string, typeof rows[number]>();
        for (const row of rows) {
          const old = byId.get(row.id);
          if (old && (old.tenantId !== tenantId || old.outletId !== outletId)) {
            throw new BadRequestException('Invalid stock item');
          }
          const owner = owners.get(row.sku);
          if (owner && owner !== row.id) throw new BadRequestException('SKU already exists in this outlet: ' + row.sku);
          const previous = changes.get(row.id) ?? old;
          if (previous?.sku && owners.get(previous.sku) === row.id) owners.delete(previous.sku);
          owners.set(row.sku, row.id);
          changes.set(row.id, row);
        }
        const values = [...changes.values()];
        const updates = values.filter(r => byId.has(r.id));
        const inserts = values.filter(r => !byId.has(r.id)).map(r => ({ ...scope, ...r }));
        if (updates.length) {
          await manager.query(`UPDATE ingredients AS i SET name = v.name, sku = v.sku, unit = v.unit,
            reorder_level = v."reorderLevel", cost_per_unit_paise = v."costPerUnitPaise",
            is_active = v."isActive", updated_at = CURRENT_TIMESTAMP
            FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, name text, sku text, unit text,
              "reorderLevel" integer, "costPerUnitPaise" integer, "isActive" boolean)
            WHERE i.id = v.id AND i.tenant_id = $2 AND i.outlet_id = $3`,
            [JSON.stringify(updates), tenantId, outletId]);
        }
        if (inserts.length) await manager.insert(IngredientEntity, inserts);
      }
      const movements = body.movements.map((row) => {
        if (!row || !UUID_RE.test(row.id) || !UUID_RE.test(row.ingredientId) ||
            typeof row.movementType !== 'string' || !/^[a-z_]{1,24}$/.test(row.movementType) ||
            !Number.isFinite(row.deltaQty) || Math.abs(row.deltaQty) >= 1e14) {
          throw new BadRequestException('Invalid stock movement');
        }
        return { ...scope, id: row.id, ingredientId: row.ingredientId, movementType: row.movementType, deltaQty: row.deltaQty,
          referenceId: row.referenceId ? String(row.referenceId).slice(0, 80) : null, reason: row.reason ? String(row.reason).slice(0, 200) : null };
      });
      if (movements.length) {
        const ids = [...new Set(movements.map((m) => m.ingredientId))];
        const matched = await manager.count(IngredientEntity, { where: { ...scope, id: In(ids) } });
        if (matched !== ids.length) throw new BadRequestException('Stock item does not belong to this outlet');
        await manager.createQueryBuilder().insert().into(StockMovementEntity).values(movements).orIgnore().execute();
      }
    });
    if (minimal) return;
    return this.listIngredientsWithBalance(tenantId, outletId);
  }

  /** Computes live stock balance strictly as sum(stock_movements.delta_qty) */
  async listIngredientsWithBalance(tenantId: string, outletId: string) {
    const [ings, balances] = await Promise.all([
      this.ingRepo.find({
        where: { tenantId, outletId }, order: { name: 'ASC' },
        select: ['id', 'outletId', 'name', 'sku', 'unit', 'costPerUnitPaise', 'isActive', 'reorderLevel', 'createdAt', 'updatedAt'],
      }),
      this.moveRepo.createQueryBuilder('m').select('m.ingredientId', 'id')
        .addSelect('SUM(m.deltaQty)', 'balance')
        .where({ tenantId, outletId }).groupBy('m.ingredientId').getRawMany(),
    ]);
    const balMap = new Map(balances.map((row) => [row.id as string, Number(row.balance)]));
    return ings.map((i) => {
      const balance = balMap.get(i.id) ?? 0;
      return { ...i, balance, counted: balMap.has(i.id), lowStock: balance <= i.reorderLevel };
    });
  }

  async recipeDirectory(tenantId: string, outletId: string) {
    // Only labels referenced by this outlet's recipes. No menu prices or stock balances.
    const recipes = await this.recipeRepo.find({
      where: { tenantId, outletId },
      select: ['id', 'itemId', 'items', 'portionSize', 'instructions', 'updatedAt'],
    });
    if (!recipes.length) return { recipes: [] };
    const dishIds = [...new Set(recipes.map(r => r.itemId))];
    const stockIds = [...new Set(recipes.flatMap(r => r.items.map(i => i.ingredientId)))];
    const [dishes, stock] = await Promise.all([
      this.recipeRepo.manager.find(MenuItemEntity, {
        where: { tenantId, outletId, id: In(dishIds) }, select: ['id', 'name'],
      }),
      this.ingRepo.find({
        where: { tenantId, outletId, id: In(stockIds) }, select: ['id', 'name', 'unit'],
      }),
    ]);
    const names = new Map(dishes.map(d => [d.id, d.name]));
    const labels = new Map(stock.map(i => [i.id, i.name + ' (' + i.unit + ')']));
    return { recipes: recipes.map(r => ({
      ...r, name: names.get(r.itemId) ?? 'Archived dish',
      items: r.items.map(({ingredientId, quantity}) => ({
        ingredientId, quantity, ingredient: labels.get(ingredientId) ?? 'Archived ingredient',
      })),
    })) };
  }

  async upsertRecipe(
    actor: AuthenticatedUser,
    body: { outletId?: string; itemId: string; portionSize?: string; instructions?: string; items: Array<{ ingredientId: string; quantity: number }> },
  ) {
    const outletId = resolveOutletId(actor, body.outletId);
    if (!body.itemId || !Array.isArray(body.items) || !body.items.length || body.items.some(line =>
      !line?.ingredientId || !Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > 1e9)) {
      throw new BadRequestException('Choose a dish and enter positive ingredient quantities');
    }
    const scope = { tenantId: actor.tenantId, outletId };
    return this.recipeRepo.manager.transaction(async manager => {
      const item = await manager.findOne(MenuItemEntity, {
        where: { ...scope, id: body.itemId }, lock: { mode: 'pessimistic_write' },
      });
      if (!item) throw new NotFoundException('Dish unavailable in this outlet');
      const ids = [...new Set(body.items.map(line => line.ingredientId))];
      if (ids.length !== body.items.length) throw new BadRequestException('Combine duplicate ingredients');
      const count = await manager.count(IngredientEntity, { where: { ...scope, isActive: true, id: In(ids) } });
      if (count !== ids.length) throw new BadRequestException('Choose active ingredients from this outlet');
      const where = { ...scope, itemId: item.id };
      const recipe = await manager.findOneBy(RecipeEntity, where) ?? manager.create(RecipeEntity, where);
      recipe.items = body.items.map(({ingredientId, quantity}) => ({ingredientId, quantity, stockOnSettlement: true}));
      recipe.portionSize = body.portionSize || '1 serving';
      recipe.instructions = body.instructions ?? recipe.instructions ?? null;
      return manager.save(recipe);
    });
  }

  async suggestRecipeAi(actor: AuthenticatedUser, body: { dishName?: string; itemId?: string; outletId?: string }) {
    const scope = { tenantId: actor.tenantId, outletId: resolveOutletId(actor, body.outletId) };
    const dish = body.itemId ? await this.recipeRepo.manager.findOneBy(MenuItemEntity, { ...scope, id: body.itemId }) : null;
    if (body.itemId && !dish) throw new NotFoundException('Dish unavailable in this outlet');
    const dishName = dish?.name ?? body.dishName?.trim();
    if (!dishName) throw new BadRequestException('Choose a dish');
    const [stock, recipes] = await Promise.all([
      this.ingRepo.find({ where: { ...scope, isActive: true }, select: ['id','name','unit'], order: { name: 'ASC' } }),
      this.recipeRepo.createQueryBuilder('r').innerJoin(MenuItemEntity, 'm',
        'm.id=r.item_id AND m.tenant_id=r.tenant_id AND m.outlet_id=r.outlet_id')
        .where('r.tenant_id=:tenantId AND r.outlet_id=:outletId', scope)
        .select('m.name','name').addSelect('m.category_id','category').addSelect('r.items','lines')
        .addSelect('m.id','id').orderBy('r.updated_at','DESC')
        .getRawMany<{name:string; category:string; id:string; lines:RecipeEntity['items']}>(),
    ]);
    const words = (name:string) => new Set(name.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean));
    const query = words(dishName);
    const ranked = recipes.map(r => {
      const terms = words(r.name);
      const matches = [...terms].filter(t => query.has(t)).length;
      const sameCategory = dish && r.category === dish.categoryId;
      const score = r.id === dish?.id ? 10 : matches * 2 / (terms.size + query.size || 1) + (sameCategory ? 0.25 : 0);
      return { ...r, score };
    }).filter(r => r.score > 0 && r.lines[0]?.stockOnSettlement).sort((a,b) => b.score - a.score);
    const source = ranked[0];
    const quantities = new Map(source?.lines.map(l => [l.ingredientId, l.quantity]));
    const suggestedIngredients = stock.flatMap(i => {
      const quantity = quantities.get(i.id);
      const named = [...words(i.name)].every(w => query.has(w));
      if (!quantity && (!named || source?.id === dish?.id && !!dish)) return [];
      return [{ ingredientId: i.id, name:i.name, unit:i.unit, quantity: quantity ?? null }];
    });
    return { dishName, source: source?.name ?? null, suggestedIngredients, ...(body.itemId ? {stock} : {}) };
  }

  async createSupplier(actor: AuthenticatedUser, body: { outletId?: string; name: string; phone?: string; gstin?: string }) {
    const outletId = resolveOutletId(actor, body.outletId);
    return this.supplierRepo.save(
      this.supplierRepo.create({
        tenantId: actor.tenantId,
        outletId,
        name: body.name,
        phone: body.phone ?? null,
        gstin: body.gstin ?? null,
      }),
    );
  }

  async listSuppliers(tenantId: string, outletId: string) {
    return this.supplierRepo.find({ where: { tenantId, outletId } });
  }

  async createPurchaseOrder(
    actor: AuthenticatedUser,
    body: { outletId?: string; supplierId: string; items: Array<{ ingredientId: string; quantity: number; unitCostPaise: number }> },
  ) {
    const outletId = resolveOutletId(actor, body.outletId);
    const totalPaise = body.items.reduce((s, it) => s + it.quantity * it.unitCostPaise, 0);
    return this.poRepo.save(
      this.poRepo.create({
        tenantId: actor.tenantId,
        outletId,
        supplierId: body.supplierId,
        poNumber: `PO-${Date.now().toString().slice(-6)}`,
        status: 'ordered',
        totalPaise,
        items: body.items,
      }),
    );
  }

  async receivePurchaseOrder(actor: AuthenticatedUser, poId: string) {
    const po = await this.poRepo.findOne({ where: { id: poId, tenantId: actor.tenantId } });
    if (!po) throw new NotFoundException('Purchase order not found');
    if (po.status === 'received') throw new BadRequestException('PO already received');
    for (const line of po.items) {
      await this.recordMovement(actor, {
        outletId: po.outletId,
        ingredientId: line.ingredientId,
        movementType: 'purchase',
        deltaQty: line.quantity,
        referenceId: po.id,
        reason: `Goods receipt ${po.poNumber}`,
      });
    }
    po.status = 'received';
    return this.poRepo.save(po);
  }

  async listPurchaseOrders(tenantId: string, outletId: string) {
    return this.poRepo.find({ where: { tenantId, outletId }, order: { createdAt: 'DESC' } });
  }
}

@Controller('api/v1')
export class InventoryController {
  constructor(private readonly invService: InventoryService) {}

  @Post('shifts/open')
  openShift(
    @CurrentUser() u: AuthenticatedUser,
    @Body('openingPaise') openingPaise: number,
    @Body('outletId') outletId?: string,
  ) {
    return this.invService.openShift(u, openingPaise ?? 0, outletId);
  }

  @Post('shifts/:id/movement')
  recordShiftMovement(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { type: 'cash_in' | 'cash_out'; amountPaise: number },
  ) {
    return this.invService.recordShiftCashMovement(u, id, body.type, body.amountPaise);
  }

  @Post('shifts/:id/close')
  closeShift(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body('actualPaise') actualPaise: number,
  ) {
    return this.invService.closeShift(u, id, actualPaise);
  }

  @Get('shifts')
  listShifts(@CurrentUser() u: AuthenticatedUser, @Query('outletId') outletId?: string) {
    return this.invService.listShifts(u.tenantId, resolveOutletId(u, outletId));
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Post('inventory/ingredients')
  createIngredient(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.invService.createIngredient(u, body);
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Post('inventory/sync')
  syncStock(@CurrentUser() user: AuthenticatedUser, @Body() body: Parameters<InventoryService['syncStock']>[1], @Headers('prefer') prefer?: string) {
    return this.invService.syncStock(user, body, prefer === 'return=minimal');
  }

  @Get('inventory/ingredients')
  listIngredients(@CurrentUser() u: AuthenticatedUser, @Query('outletId') outletId?: string) {
    return this.invService.listIngredientsWithBalance(u.tenantId, resolveOutletId(u, outletId));
  }

  @Get('inventory/movements')
  listMovements(
    @CurrentUser() u: AuthenticatedUser,
    @Query('outletId') outletId?: string,
    @Query('ingredientId') ingredientId?: string,
  ) {
    const where: Record<string, string> = { tenantId: u.tenantId, outletId: resolveOutletId(u, outletId) };
    if (ingredientId) where.ingredientId = ingredientId;
    return this.invService['moveRepo'].find({
      where,
      order: { createdAt: 'DESC' },
      take: 200,
    });
  }

  @Get('recipes')
  listRecipes(@CurrentUser() u: AuthenticatedUser, @Query('outletId') outletId?: string, @Query('view') view?: string) {
    if (view === 'directory') return this.invService.recipeDirectory(u.tenantId, resolveOutletId(u, outletId));
    return this.invService['recipeRepo'].find({
      where: { tenantId: u.tenantId, outletId: resolveOutletId(u, outletId) },
    });
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Post('inventory/movements')
  recordMovement(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.invService.recordMovement(u, body);
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Post('recipes')
  upsertRecipe(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.invService.upsertRecipe(u, body);
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Delete('recipes/:id')
  async removeRecipe(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Query('outletId') outletId?: string) {
    const result = await this.invService['recipeRepo'].delete({
      tenantId: u.tenantId, outletId: resolveOutletId(u, outletId), id,
    });
    return { removed: result.affected === 1 };
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Post('recipes/ai-suggest')
  suggestRecipe(@CurrentUser() u: AuthenticatedUser, @Body() body: { dishName?: string; itemId?: string; outletId?: string }) {
    return this.invService.suggestRecipeAi(u, body);
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Post('suppliers')
  createSupplier(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.invService.createSupplier(u, body);
  }

  @Get('suppliers')
  listSuppliers(@CurrentUser() u: AuthenticatedUser, @Query('outletId') outletId?: string) {
    return this.invService.listSuppliers(u.tenantId, resolveOutletId(u, outletId));
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Post('purchase-orders')
  createPo(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.invService.createPurchaseOrder(u, body);
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Post('purchase-orders/:id/receive')
  receivePo(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    return this.invService.receivePurchaseOrder(u, id);
  }

  @Get('purchase-orders')
  listPos(@CurrentUser() u: AuthenticatedUser, @Query('outletId') outletId?: string) {
    return this.invService.listPurchaseOrders(u.tenantId, resolveOutletId(u, outletId));
  }
}

@Module({
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([
      CashShiftEntity,
      IngredientEntity,
      StockMovementEntity,
      RecipeEntity,
      SupplierEntity,
      PurchaseOrderEntity,
    ]),
  ],
  controllers: [InventoryController],
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
