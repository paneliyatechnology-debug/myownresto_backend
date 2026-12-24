import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, MoreThan, Repository } from 'typeorm';
import { assertGstRate, assertPaise } from '../../../common/money.util';
import { AuthenticatedUser } from '../../auth/decorators/auth.decorators';
import { AuditLogService } from '../../auth/services/audit-log.service';
import {
  BulkItemActionDto,
  CreateCategoryDto,
  CreateHappyHourDto,
  CreateMenuItemDto,
  TranslateMenuDto,
  UpsertOutletOverrideDto,
  UpdateCategoryDto,
  UpdateMenuItemDto,
} from '../dto/menu.dto';
import { CategoryEntity } from '../entities/category.entity';
import { HappyHourRuleEntity } from '../entities/happy-hour-rule.entity';
import { ItemAddonEntity } from '../entities/item-addon.entity';
import { ItemVariantEntity } from '../entities/item-variant.entity';
import { MenuItemEntity } from '../entities/menu-item.entity';
import { OutletPriceOverrideEntity } from '../entities/outlet-price-override.entity';
import { groupMenuOptions, registerItemFields } from '../menu-response';
import { MenuTranslationService } from './menu-translation.service';

@Injectable()
export class MenuService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly auditLogService: AuditLogService,
    private readonly translationService: MenuTranslationService,
    @InjectRepository(CategoryEntity)
    private readonly categoryRepo: Repository<CategoryEntity>,
    @InjectRepository(MenuItemEntity)
    private readonly itemRepo: Repository<MenuItemEntity>,
    @InjectRepository(ItemVariantEntity)
    private readonly variantRepo: Repository<ItemVariantEntity>,
    @InjectRepository(ItemAddonEntity)
    private readonly addonRepo: Repository<ItemAddonEntity>,
    @InjectRepository(OutletPriceOverrideEntity)
    private readonly overrideRepo: Repository<OutletPriceOverrideEntity>,
    @InjectRepository(HappyHourRuleEntity)
    private readonly happyHourRepo: Repository<HappyHourRuleEntity>,
  ) {}

  async createCategory(actor: AuthenticatedUser, dto: CreateCategoryDto) {
    const outletId = dto.outletId ?? actor.outletId;
    const category = await this.categoryRepo.save(
      this.categoryRepo.create({
        tenantId: actor.tenantId,
        outletId,
        name: dto.name,
        sortOrder: dto.sortOrder ?? 0,
        isActive: true,
      }),
    );

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId,
      userId: actor.userId,
      action: 'menu.category_created',
      resource: 'category',
      resourceId: category.id,
      metadata: { name: category.name },
    });

    return category;
  }

  async listCategories(tenantId: string, outletId?: string) {
    return this.categoryRepo.find({
      select: ['id', 'name', 'sortOrder', 'isActive'],
      where: outletId ? { tenantId, outletId } : { tenantId },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
  }

  async updateCategory(actor: AuthenticatedUser, categoryId: string, dto: UpdateCategoryDto) {
    const category = await this.categoryRepo.findOne({ where: { id: categoryId, tenantId: actor.tenantId } });
    if (!category) throw new NotFoundException('Category not found');
    Object.assign(category, dto);
    const saved = await this.categoryRepo.save(category);
    await this.auditLogService.record({ tenantId: actor.tenantId, outletId: category.outletId, userId: actor.userId, action: 'menu.category_updated', resource: 'category', resourceId: category.id, metadata: { ...dto } });
    return saved;
  }

  async deleteCategory(actor: AuthenticatedUser, categoryId: string) {
    const category = await this.categoryRepo.findOne({ where: { id: categoryId, tenantId: actor.tenantId } });
    if (!category) throw new NotFoundException('Category not found');
    const itemCount = await this.itemRepo.count({ where: { tenantId: actor.tenantId, categoryId } });
    if (itemCount > 0) throw new BadRequestException('Move or delete the menu items in this category first');
    await this.categoryRepo.softDelete(category.id);
    await this.auditLogService.record({ tenantId: actor.tenantId, outletId: category.outletId, userId: actor.userId, action: 'menu.category_deleted', resource: 'category', resourceId: category.id, metadata: { name: category.name } });
    return { id: category.id, deleted: true };
  }

  async createItem(actor: AuthenticatedUser, dto: CreateMenuItemDto) {
    const outletId = dto.outletId ?? actor.outletId;
    assertPaise(dto.basePricePaise, 'basePricePaise');
    const gstRate = assertGstRate(dto.gstRate ?? 5);

    const category = await this.categoryRepo.findOne({
      where: { id: dto.categoryId, tenantId: actor.tenantId },
    });
    if (!category) {
      throw new NotFoundException('Category not found in your restaurant');
    }

    const created = await this.dataSource.transaction(async (manager) => {
      const item = await manager.save(
        manager.create(MenuItemEntity, {
          tenantId: actor.tenantId,
          outletId,
          categoryId: category.id,
          name: dto.name,
          description: dto.description ?? null,
          dietaryType: dto.dietaryType ?? 'veg',
          basePricePaise: dto.basePricePaise,
          gstRate,
          gstMode: dto.gstMode ?? 'exclusive',
          hsnCode: dto.hsnCode ?? null,
          barcode: dto.barcode ?? null,
          imageUrl: dto.imageUrl ?? null,
          kitchenStation: dto.kitchenStation ?? 'main',
          isAvailable: dto.isAvailable ?? true,
          subcategory: dto.subcategory ?? null,
          discountedPricePaise: dto.discountedPricePaise ?? null,
          prepTimeMins: dto.prepTimeMins ?? 15,
          isRecommended: dto.isRecommended ?? false,
          dineInAvailable: dto.dineInAvailable ?? true,
          takeawayAvailable: dto.takeawayAvailable ?? true,
          onlineAvailable: dto.onlineAvailable ?? true,
          sortOrder: dto.sortOrder ?? 0,
          translations: {},
        }),
      );

      const variants = dto.variants?.length
        ? await manager.save(
            dto.variants.map((v) =>
              manager.create(ItemVariantEntity, {
                tenantId: actor.tenantId,
                outletId,
                itemId: item.id,
                name: v.name,
                pricePaise: assertPaise(v.pricePaise, 'variant.pricePaise'),
                isDefault: v.isDefault ?? false,
              }),
            ),
          )
        : [];

      const addons = dto.addons?.length
        ? await manager.save(
            dto.addons.map((a) =>
              manager.create(ItemAddonEntity, {
                tenantId: actor.tenantId,
                outletId,
                itemId: item.id,
                groupName: a.groupName,
                name: a.name,
                pricePaise: assertPaise(a.pricePaise, 'addon.pricePaise'),
                isRequired: a.isRequired ?? false,
              }),
            ),
          )
        : [];

      return { item, variants, addons };
    });

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId,
      userId: actor.userId,
      action: 'menu.item_created',
      resource: 'item',
      resourceId: created.item.id,
      metadata: { name: created.item.name, basePricePaise: created.item.basePricePaise },
    });

    return created;
  }

  async listItems(tenantId: string, outletId?: string, view?: string) {
    const where = outletId ? { tenantId, outletId } : { tenantId };
    const order = { sortOrder: 'ASC', name: 'ASC' } as const;
    if (view === 'report') {
      return this.itemRepo.find({ where, order, select: ['id', 'categoryId', 'name', 'basePricePaise', 'gstRate', 'hsnCode'] });
    }
    const register = view === 'register';
    const items = await this.itemRepo.find({
      where, order,
      select: register ? registerItemFields : [
        ...registerItemFields, 'subcategory', 'discountedPricePaise', 'prepTimeMins', 'isRecommended',
        'onlineAvailable', 'translations',
      ],
    });
    if (!items.length) return [];
    const [variants, addons, overrides, happyHours] = await Promise.all([
      this.variantRepo.find({ where, select: ['id', 'itemId', 'name', 'pricePaise', 'isDefault'] }),
      this.addonRepo.find({ where, select: ['id', 'itemId', 'name', 'groupName', 'pricePaise', 'isRequired'] }),
      outletId && !register ? this.overrideRepo.find({
        where, select: ['id', 'itemId', 'pricePaise', 'isAvailable'],
      }) : [],
      outletId && !register ? this.happyHourRepo.find({
        where: { ...where, isActive: true },
        select: ['id', 'itemId', 'label', 'promoPricePaise', 'startTime', 'endTime', 'daysOfWeek', 'isActive'],
      }) : [],
    ]);
    const byVariant = groupMenuOptions(variants);
    const byAddon = groupMenuOptions(addons);
    const byOverride = groupMenuOptions(overrides);
    const byRule = groupMenuOptions(happyHours);
    return items.map(item => ({
      ...item,
      variants: byVariant.get(item.id) ?? [],
      addons: byAddon.get(item.id) ?? [],
      ...(!register && {
        outletOverride: byOverride.get(item.id)?.[0] ?? null,
        happyHourRules: byRule.get(item.id) ?? [],
      }),
    }));
  }

  async updateItem(actor: AuthenticatedUser, itemId: string, dto: UpdateMenuItemDto) {
    const item = await this.itemRepo.findOne({ where: { id: itemId, tenantId: actor.tenantId } });
    if (!item) throw new NotFoundException('Menu item not found');
    if (dto.categoryId) {
      const category = await this.categoryRepo.findOne({ where: { id: dto.categoryId, tenantId: actor.tenantId } });
      if (!category) throw new NotFoundException('Category not found in your restaurant');
    }
    if (dto.basePricePaise !== undefined) assertPaise(dto.basePricePaise, 'basePricePaise');
    if (dto.gstRate !== undefined) assertGstRate(dto.gstRate);
    const { variants, addons, ...patch } = dto;
    const saved = await this.dataSource.transaction(async (manager) => {
      const current = await manager.findOne(MenuItemEntity, {
        where: { tenantId: actor.tenantId, outletId: actor.outletId, id: itemId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!current) throw new NotFoundException('Menu item not found in this outlet');
      const scope = { tenantId: actor.tenantId, outletId: current.outletId, itemId };
      if (variants != null) {
        if (variants.filter(v => v.isDefault).length > 1) throw new BadRequestException('Choose one default variant');
        await manager.delete(ItemVariantEntity, scope);
        if (variants.length) await manager.insert(ItemVariantEntity, variants.map(v => ({
          ...scope, name: v.name, pricePaise: assertPaise(v.pricePaise, 'variant.pricePaise'), isDefault: !!v.isDefault,
        })));
      }
      if (addons != null) {
        await manager.delete(ItemAddonEntity, scope);
        if (addons.length) await manager.insert(ItemAddonEntity, addons.map(a => ({
          ...scope, name: a.name, groupName: a.groupName, pricePaise: assertPaise(a.pricePaise, 'addon.pricePaise'), isRequired: !!a.isRequired,
        })));
      }
      return manager.save(Object.assign(current, patch));
    });
    await this.auditLogService.record({ tenantId: actor.tenantId, outletId: item.outletId, userId: actor.userId, action: 'menu.item_updated', resource: 'item', resourceId: item.id, metadata: { ...dto } });
    return saved;
  }

  async deleteItem(actor: AuthenticatedUser, itemId: string) {
    const item = await this.itemRepo.findOne({ where: { id: itemId, tenantId: actor.tenantId } });
    if (!item) throw new NotFoundException('Menu item not found');
    await this.dataSource.transaction(async (manager) => {
      await manager.softDelete(ItemVariantEntity, { itemId, tenantId: actor.tenantId });
      await manager.softDelete(ItemAddonEntity, { itemId, tenantId: actor.tenantId });
      await manager.softDelete(MenuItemEntity, { id: itemId, tenantId: actor.tenantId });
    });
    await this.auditLogService.record({ tenantId: actor.tenantId, outletId: item.outletId, userId: actor.userId, action: 'menu.item_deleted', resource: 'item', resourceId: item.id, metadata: { name: item.name } });
    return { id: item.id, deleted: true };
  }

  async duplicateItem(actor: AuthenticatedUser, itemId: string) {
    const source = await this.itemRepo.findOne({ where: { id: itemId, tenantId: actor.tenantId } });
    if (!source) throw new NotFoundException('Menu item not found');
    const copy = await this.itemRepo.save(
      this.itemRepo.create({
        tenantId: source.tenantId,
        outletId: source.outletId,
        categoryId: source.categoryId,
        name: `${source.name} (Copy)`.slice(0, 155),
        description: source.description,
        dietaryType: source.dietaryType,
        basePricePaise: source.basePricePaise,
        gstRate: source.gstRate,
        gstMode: source.gstMode,
        hsnCode: source.hsnCode,
        barcode: null,
        imageUrl: source.imageUrl,
        kitchenStation: source.kitchenStation,
        isAvailable: source.isAvailable,
        subcategory: source.subcategory,
        discountedPricePaise: source.discountedPricePaise,
        prepTimeMins: source.prepTimeMins,
        isRecommended: source.isRecommended,
        dineInAvailable: source.dineInAvailable,
        takeawayAvailable: source.takeawayAvailable,
        onlineAvailable: source.onlineAvailable,
        sortOrder: source.sortOrder + 1,
        translations: source.translations || {},
      }),
    );
    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: source.outletId,
      userId: actor.userId,
      action: 'menu.item_duplicated',
      resource: 'item',
      resourceId: copy.id,
      metadata: { sourceItemId: source.id, name: copy.name },
    });
    return copy;
  }

  async reorderItems(actor: AuthenticatedUser, itemIds: string[]) {
    if (!itemIds.length) return { updated: 0 };
    await this.dataSource.transaction(async (manager) => {
      for (let i = 0; i < itemIds.length; i++) {
        await manager.update(
          MenuItemEntity,
          { id: itemIds[i], tenantId: actor.tenantId },
          { sortOrder: i },
        );
      }
    });
    return { updated: itemIds.length };
  }

  async reorderCategories(actor: AuthenticatedUser, categoryIds: string[]) {
    if (!categoryIds.length) return { updated: 0 };
    await this.dataSource.transaction(async (manager) => {
      for (let i = 0; i < categoryIds.length; i++) {
        await manager.update(
          CategoryEntity,
          { id: categoryIds[i], tenantId: actor.tenantId },
          { sortOrder: i },
        );
      }
    });
    return { updated: categoryIds.length };
  }

  async bulkItemAction(actor: AuthenticatedUser, dto: BulkItemActionDto) {
    if (!dto.itemIds.length) return { affected: 0 };
    if (dto.action === 'change_category') {
      if (!dto.categoryId) throw new BadRequestException('categoryId is required');
      const cat = await this.categoryRepo.findOne({
        where: { id: dto.categoryId, tenantId: actor.tenantId },
      });
      if (!cat) throw new NotFoundException('Target category not found');
      await this.itemRepo.update(
        { id: In(dto.itemIds), tenantId: actor.tenantId },
        { categoryId: cat.id },
      );
      return { affected: dto.itemIds.length };
    }
    if (dto.action === 'enable' || dto.action === 'disable') {
      await this.itemRepo.update(
        { id: In(dto.itemIds), tenantId: actor.tenantId },
        { isAvailable: dto.action === 'enable' },
      );
      return { affected: dto.itemIds.length };
    }
    if (dto.action === 'delete') {
      await this.itemRepo.softDelete({ id: In(dto.itemIds), tenantId: actor.tenantId });
      return { affected: dto.itemIds.length };
    }
    return { affected: 0 };
  }

  async toggleAvailability(
    actor: AuthenticatedUser,
    itemId: string,
    isAvailable: boolean,
  ) {
    const item = await this.itemRepo.findOne({
      where: { id: itemId, tenantId: actor.tenantId },
    });
    if (!item) {
      throw new NotFoundException('Menu item not found');
    }

    item.isAvailable = isAvailable;
    await this.itemRepo.save(item);

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: item.outletId,
      userId: actor.userId,
      action: 'menu.item_availability_toggled',
      resource: 'item',
      resourceId: item.id,
      metadata: { isAvailable },
    });

    return item;
  }

  async upsertOutletOverride(
    actor: AuthenticatedUser,
    itemId: string,
    dto: UpsertOutletOverrideDto,
  ) {
    assertPaise(dto.pricePaise, 'pricePaise');
    const item = await this.itemRepo.findOne({
      where: { id: itemId, tenantId: actor.tenantId },
    });
    if (!item) {
      throw new NotFoundException('Menu item not found');
    }

    let override = await this.overrideRepo.findOne({
      where: { tenantId: actor.tenantId, outletId: dto.outletId, itemId },
    });

    if (override) {
      override.pricePaise = dto.pricePaise;
      if (dto.isAvailable !== undefined) {
        override.isAvailable = dto.isAvailable;
      }
    } else {
      override = this.overrideRepo.create({
        tenantId: actor.tenantId,
        outletId: dto.outletId,
        itemId,
        pricePaise: dto.pricePaise,
        isAvailable: dto.isAvailable ?? true,
      });
    }

    return this.overrideRepo.save(override);
  }

  async createHappyHourRule(
    actor: AuthenticatedUser,
    itemId: string,
    dto: CreateHappyHourDto,
  ) {
    assertPaise(dto.promoPricePaise, 'promoPricePaise');
    const item = await this.itemRepo.findOne({
      where: { id: itemId, tenantId: actor.tenantId },
    });
    if (!item) {
      throw new NotFoundException('Menu item not found');
    }

    return this.happyHourRepo.save(
      this.happyHourRepo.create({
        tenantId: actor.tenantId,
        outletId: dto.outletId ?? actor.outletId,
        itemId,
        label: dto.label,
        promoPricePaise: dto.promoPricePaise,
        startTime: dto.startTime,
        endTime: dto.endTime,
        daysOfWeek: dto.daysOfWeek ?? '1,2,3,4,5,6,7',
        isActive: true,
      }),
    );
  }

  async translateMenu(actor: AuthenticatedUser, dto: TranslateMenuDto) {
    const items = await this.itemRepo.find({
      where: { tenantId: actor.tenantId },
    });
    const targetItems = dto.itemIds?.length
      ? items.filter((i) => dto.itemIds!.includes(i.id))
      : items;

    const { provider, results } = await this.translationService.translateItems(
      targetItems.map((i) => ({ id: i.id, name: i.name, description: i.description })),
      dto.targetLanguage,
    );

    const byId = new Map(results.map((r) => [r.id, r]));
    for (const item of targetItems) {
      const translated = byId.get(item.id);
      if (translated) {
        item.translations = {
          ...(item.translations || {}),
          [dto.targetLanguage]: {
            name: translated.name,
            description: translated.description,
          },
        };
        await this.itemRepo.save(item);
      }
    }

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: actor.outletId,
      userId: actor.userId,
      action: 'menu.ai_translated',
      resource: 'item',
      metadata: { targetLanguage: dto.targetLanguage, count: results.length, provider },
    });

    return { provider, targetLanguage: dto.targetLanguage, updatedCount: results.length, results };
  }

  /**
   * Delta sync endpoint for offline POS/KIOSK devices (server wins for menu).
   * Returns only records updated (or soft-deleted) after `sinceIso`.
   */
  async syncSince(tenantId: string, outletId: string, sinceIso?: string) {
    const sinceDate = sinceIso ? new Date(sinceIso) : new Date(0);
    const serverTime = new Date().toISOString();

    const [categories, items, variants, addons, outletOverrides, happyHourRules] =
      await Promise.all([
        this.categoryRepo.find({
          where: { tenantId, updatedAt: MoreThan(sinceDate) },
          withDeleted: true,
        }),
        this.itemRepo.find({
          where: { tenantId, updatedAt: MoreThan(sinceDate) },
          withDeleted: true,
        }),
        this.variantRepo.find({
          where: { tenantId, updatedAt: MoreThan(sinceDate) },
          withDeleted: true,
        }),
        this.addonRepo.find({
          where: { tenantId, updatedAt: MoreThan(sinceDate) },
          withDeleted: true,
        }),
        this.overrideRepo.find({
          where: { tenantId, outletId, updatedAt: MoreThan(sinceDate) },
        }),
        this.happyHourRepo.find({
          where: { tenantId, outletId, updatedAt: MoreThan(sinceDate) },
        }),
      ]);

    return {
      serverTime,
      since: sinceDate.toISOString(),
      conflictRule: 'server_wins',
      categories,
      items,
      variants,
      addons,
      outletOverrides,
      happyHourRules,
    };
  }
}
