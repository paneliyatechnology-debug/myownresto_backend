import 'dotenv/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { compressApiResponses, MinimalWriteResponse } from './common/api-response';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './modules/auth/auth.module';
import { AccountingModule } from './modules/accounting/accounting.module';
import { ChannelsModule } from './modules/channels/channels.module';
import { CrmModule } from './modules/crm/crm.module';
import { GrowthModule } from './modules/growth/growth.module';
import { HealthModule } from './modules/health/health.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { KotModule } from './modules/kot/kot.module';
import { MenuModule } from './modules/menu/menu.module';
import { MultiOutletModule } from './modules/multi-outlet/multi-outlet.module';
import { OnlineOrderingModule } from './modules/online-ordering/online-ordering.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { ReportsModule } from './modules/reports/reports.module';
import { SyncModule } from './modules/sync/sync.module';

@Module({
  providers: [{ provide: APP_INTERCEPTOR, useClass: MinimalWriteResponse }],
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/rasoios',
      autoLoadEntities: true,
      synchronize: false,
    }),
    HealthModule,
    AuthModule,
    RealtimeModule,
    MenuModule,
    KotModule,
    OrdersModule,
    PaymentsModule,
    InventoryModule,
    CrmModule,
    ReportsModule,
    ChannelsModule,
    GrowthModule,
    AccountingModule,
    MultiOutletModule,
    OnlineOrderingModule,
    SyncModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(compressApiResponses).forRoutes('*');
  }
}
