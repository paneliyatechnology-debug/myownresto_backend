import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountingModule } from '../accounting/accounting.module';
import { AuthModule } from '../auth/auth.module';
import { OrderEntity } from '../orders/entities/order.entity';
import { TableEntity } from '../orders/entities/table.entity';
import { PaymentEntity } from './entities/payment.entity';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { RazorpayAccountEntity } from './entities/razorpay-account.entity';
import { RazorpayAccountService } from './razorpay-account.service';

@Module({
  imports: [
    AuthModule,
    AccountingModule,
    TypeOrmModule.forFeature([PaymentEntity, OrderEntity, TableEntity, RazorpayAccountEntity]),
  ],
  controllers: [PaymentsController],
  providers: [PaymentsService, RazorpayAccountService],
  exports: [PaymentsService, RazorpayAccountService],
})
export class PaymentsModule {}
