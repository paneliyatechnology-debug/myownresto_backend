import { WaiterTicketController } from './waiter-ticket.controller';
import { UsbPrinters } from './usb-printers';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { KotEntity } from './entities/kot.entity';
import { KdsGateway } from './kds.gateway';
import { KotController } from './kot.controller';
import { KotService } from './kot.service';
import { CupsTransport, PrinterService } from './printer.service';

@Module({
  imports: [AuthModule, TypeOrmModule.forFeature([KotEntity])],
  controllers: [KotController, WaiterTicketController],
  providers: [UsbPrinters, KotService, CupsTransport, PrinterService, KdsGateway],
  exports: [KotService, PrinterService, KdsGateway],
})
export class KotModule {}
