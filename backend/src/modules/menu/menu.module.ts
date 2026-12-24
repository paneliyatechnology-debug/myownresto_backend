import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { MenuController } from './controllers/menu.controller';
import { CategoryEntity } from './entities/category.entity';
import { HappyHourRuleEntity } from './entities/happy-hour-rule.entity';
import { ItemAddonEntity } from './entities/item-addon.entity';
import { ItemVariantEntity } from './entities/item-variant.entity';
import { MenuImportJobEntity } from './entities/menu-import-job.entity';
import { MenuItemEntity } from './entities/menu-item.entity';
import { OutletPriceOverrideEntity } from './entities/outlet-price-override.entity';
import { MenuAiService } from './services/menu-ai.service';
import { MenuImportService } from './services/menu-import.service';
import { MenuTranslationService } from './services/menu-translation.service';
import { MenuService } from './services/menu.service';

@Module({
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([
      CategoryEntity,
      MenuItemEntity,
      ItemVariantEntity,
      ItemAddonEntity,
      OutletPriceOverrideEntity,
      HappyHourRuleEntity,
      MenuImportJobEntity,
    ]),
  ],
  controllers: [MenuController],
  providers: [MenuService, MenuImportService, MenuTranslationService, MenuAiService],
  exports: [MenuService],
})
export class MenuModule {}
