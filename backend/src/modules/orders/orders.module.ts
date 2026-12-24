import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { KotEntity } from '../kot/entities/kot.entity';
import { KotModule } from '../kot/kot.module';
import { MenuItemEntity } from '../menu/entities/menu-item.entity';
import { AreaEntity } from './entities/area.entity';
import { OrderActivityEntity } from './entities/order-activity.entity';
import { OrderItemEntity } from './entities/order-item.entity';
import { OrderEntity } from './entities/order.entity';
import { TableEntity } from './entities/table.entity';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [
    AuthModule,
    KotModule,
    TypeOrmModule.forFeature([
      AreaEntity,
      TableEntity,
      OrderEntity,
      OrderItemEntity,
      OrderActivityEntity,
      KotEntity,
      MenuItemEntity,
    ]),
  ],
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
