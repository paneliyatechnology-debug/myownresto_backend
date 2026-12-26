import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Delete,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PermissionKey } from '../../auth/constants/permissions.constant';
import {
  AuthenticatedUser,
  CurrentUser,
  RequirePermissions,
} from '../../auth/decorators/auth.decorators';
import {
  BulkItemActionDto,
  BulkSaveMenuDto,
  CreateCategoryDto,
  CreateHappyHourDto,
  CreateMenuItemDto,
  GenerateDishImageDto,
  ReorderIdsDto,
  ToggleAvailabilityDto,
  TranslateMenuDto,
  UpsertOutletOverrideDto,
  UpdateCategoryDto,
  UpdateMenuItemDto,
} from '../dto/menu.dto';
import { MenuAiService } from '../services/menu-ai.service';
import { MenuImportService } from '../services/menu-import.service';
import { MenuService } from '../services/menu.service';

@Controller('api/v1/menu')
export class MenuController {
  constructor(
    private readonly menuService: MenuService,
    private readonly menuImportService: MenuImportService,
    private readonly menuAiService: MenuAiService,
  ) {}

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('categories')
  createCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCategoryDto,
  ) {
    return this.menuService.createCategory(user, dto);
  }

  @Get('categories')
  listCategories(
    @CurrentUser() user: AuthenticatedUser,
    @Query('outletId') outletId?: string,
  ) {
    return this.menuService.listCategories(user.tenantId, outletId ?? user.outletId);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('categories/reorder')
  reorderCategories(@CurrentUser() user: AuthenticatedUser, @Body() dto: ReorderIdsDto) {
    return this.menuService.reorderCategories(user, dto.ids);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Patch('categories/:id')
  updateCategory(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateCategoryDto) {
    return this.menuService.updateCategory(user, id, dto);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Delete('categories/:id')
  deleteCategory(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.menuService.deleteCategory(user, id);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('items')
  createItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateMenuItemDto,
  ) {
    return this.menuService.createItem(user, dto);
  }

  @Get('items')
  listItems(
    @CurrentUser() user: AuthenticatedUser,
    @Query('outletId') outletId?: string,
    @Query('view') view?: string,
    @Query('include') include?: string,
    @Query('images') images?: string,
  ) {
    const outlet = outletId ?? user.outletId;
    const items = this.menuService.listItems(user.tenantId, outlet, view);
    if (include !== 'categories') return items;
    return Promise.all([items, this.menuService.listCategories(user.tenantId, outlet)])
      .then(([items, categories]) => {
        if (view !== 'register') return { items, categories };
        const hash = createHash('sha256');
        for (const item of items) hash.update(item.id).update(item.imageUrl ?? '');
        const imageRevision = hash.digest('hex');
        if (images !== imageRevision) return { items, categories, imageRevision };
        return { items: items.map(item => ({ ...item, imageUrl: undefined })),
          categories, imageRevision, reuseImages: true };
      });
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('items/reorder')
  reorderItems(@CurrentUser() user: AuthenticatedUser, @Body() dto: ReorderIdsDto) {
    return this.menuService.reorderItems(user, dto.ids);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('items/bulk')
  bulkItemAction(@CurrentUser() user: AuthenticatedUser, @Body() dto: BulkItemActionDto) {
    return this.menuService.bulkItemAction(user, dto);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('items/:id/duplicate')
  duplicateItem(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.menuService.duplicateItem(user, id);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Patch('items/:id')
  updateItem(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateMenuItemDto) {
    return this.menuService.updateItem(user, id, dto);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Delete('items/:id')
  deleteItem(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.menuService.deleteItem(user, id);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Patch('items/:id/availability')
  toggleAvailability(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') itemId: string,
    @Body() dto: ToggleAvailabilityDto,
  ) {
    return this.menuService.toggleAvailability(user, itemId, dto.isAvailable);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Put('items/:id/outlet-override')
  upsertOutletOverride(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') itemId: string,
    @Body() dto: UpsertOutletOverrideDto,
  ) {
    return this.menuService.upsertOutletOverride(user, itemId, dto);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('items/:id/happy-hours')
  createHappyHourRule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') itemId: string,
    @Body() dto: CreateHappyHourDto,
  ) {
    return this.menuService.createHappyHourRule(user, itemId, dto);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('import')
  @UseInterceptors(FileInterceptor('file'))
  importMenu(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file?: { buffer: Buffer },
    @Query('outletId') outletId?: string,
  ) {
    if (!file?.buffer) {
      throw new BadRequestException('CSV or Excel file is required in "file" field');
    }
    return this.menuImportService.importBuffer(
      user.tenantId,
      outletId ?? user.outletId,
      file.buffer,
    );
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('translate')
  translateMenu(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TranslateMenuDto,
  ) {
    return this.menuService.translateMenu(user, dto);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('ai/generate-image')
  generateDishImage(@Body() dto: GenerateDishImageDto) {
    return this.menuAiService.generateDishImage(dto.itemName, dto.regenerateSeed);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('ai/parse-menu-card')
  @UseInterceptors(FileInterceptor('file'))
  parseMenuCard(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file?: { buffer: Buffer; mimetype: string; originalname?: string },
    @Query('outletId') outletId?: string,
  ) {
    if (!file?.buffer) {
      throw new BadRequestException('Menu card image or PDF is required in "file" field');
    }
    return this.menuAiService.parseMenuCard(
      user,
      file.buffer,
      file.mimetype || 'image/jpeg',
      file.originalname || 'menu-card',
      outletId,
    );
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Get('ai/import-jobs/active')
  getActiveImportJob(
    @CurrentUser() user: AuthenticatedUser,
    @Query('outletId') outletId?: string,
  ) {
    return this.menuAiService.getActiveImportJob(user, outletId);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Get('ai/import-jobs/:id')
  getImportJob(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.menuAiService.getImportJob(user, id);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('ai/import-jobs/:id/dismiss')
  dismissImportJob(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.menuAiService.dismissImportJob(user, id);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('ai/import-jobs/:id/items/:index/save')
  saveSequentialJobItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('index') index: string,
    @Body() body: any,
  ) {
    return this.menuAiService.saveSequentialJobItem(user, id, Number(index), body);
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Patch('ai/import-jobs/:id/items/:index/status')
  updateSequentialJobItemStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('index') index: string,
    @Body() body: { status: 'skipped' | 'failed' | 'pending'; error?: string },
  ) {
    return this.menuAiService.updateSequentialJobItemStatus(
      user,
      id,
      Number(index),
      body.status,
      body.error,
    );
  }

  @RequirePermissions(PermissionKey.EDIT_MENU)
  @Post('ai/bulk-save')
  bulkSaveMenuItems(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BulkSaveMenuDto,
  ) {
    return this.menuAiService.bulkSaveMenuItems(user, dto.items, dto.outletId, dto.jobId);
  }

  @Get('sync')
  syncSince(
    @CurrentUser() user: AuthenticatedUser,
    @Query('since') since?: string,
    @Query('outletId') outletId?: string,
  ) {
    return this.menuService.syncSince(
      user.tenantId,
      outletId ?? user.outletId,
      since,
    );
  }
}
