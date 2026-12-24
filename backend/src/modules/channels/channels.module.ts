import {publicChannelEnabled} from '../growth/catalog';
import {readPolicy} from '../orders/booking-policy';
import {bookableTable} from '../orders/table-booking';
import { PermissionKey } from '../auth/constants/permissions.constant';
import {
  BadRequestException, ConflictException, ParseUUIDPipe,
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
  Column, UpdateDateColumn,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Repository,
} from 'typeorm';
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedUser, CurrentUser, Public, RequirePermissions } from '../auth/decorators/auth.decorators';
import { MenuItemEntity } from '../menu/entities/menu-item.entity';
import { TableEntity } from '../orders/entities/table.entity';

@Entity('waitlist_entries')
export class WaitlistEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'guest_name', type: 'varchar' }) guestName!: string;
  @Column({ type: 'varchar' }) phone!: string;
  @Column({ name: 'party_size', type: 'int' }) partySize!: number;
  @Column({ type: 'varchar' }) status!: 'waiting' | 'notified' | 'seated' | 'cancelled' | 'no_show';
  @Column({ name: 'assigned_table_id', type: 'uuid', nullable: true }) assignedTableId!: string | null;
  @Column({name:'seated_at',type:'timestamptz',nullable:true}) seatedAt!:Date|null;
  @Column({ type: 'varchar', nullable: true }) token!: string | null;
  @Column({ name: 'preferred_seating', type: 'varchar', nullable: true }) preferredSeating!: string | null;
  @Column({ name: 'estimated_wait_minutes', type: 'int', nullable: true }) estimatedWaitMinutes!: number | null;
  @Column({ name: 'special_instructions', type: 'text', nullable: true }) specialInstructions!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('reservations')
export class ReservationEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'guest_name', type: 'varchar' }) guestName!: string;
  @Column({ type: 'varchar' }) phone!: string;
  @Column({ type: 'varchar', nullable: true }) email!: string | null;
  @Column({ name: 'party_size', type: 'int' }) partySize!: number;
  @Column({name:'online_order_id',type:'uuid',nullable:true}) onlineOrderId!:string|null;
  @Column({ name: 'reserved_at', type: 'timestamptz' }) reservedAt!: Date;
  @Column({ name: 'table_id', type: 'uuid', nullable: true }) tableId!: string | null;
  @Column({ type: 'varchar' }) status!: 'pending' | 'confirmed' | 'checked_in' | 'seated' | 'completed' | 'cancelled' | 'no_show';
  @Column({ name: 'expected_duration_minutes', type: 'int', default: 90 }) expectedDurationMinutes!: number;
  @Column({ type: 'varchar', nullable: true }) occasion!: string | null;
  @Column({ name: 'special_instructions', type: 'text', nullable: true }) specialInstructions!: string | null;
  @Column({ type: 'varchar', default: 'walk_in' }) source!: string;
  @Column({ name: 'advance_paise', type: 'int', default: 0 }) advancePaise!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('aggregator_orders')
@Index(['tenantId', 'provider', 'externalOrderId'], { unique: true })
export class AggregatorOrderEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar', length: 24 }) provider!: 'swiggy' | 'zomato' | 'rapido';
  @Column({ name: 'external_order_id', type: 'varchar', length: 80 }) externalOrderId!: string;
  @Column({ type: 'varchar', length: 24, default: 'pending' }) status!: 'pending' | 'accepted' | 'rejected' | 'ready';
  @Column({ name: 'raw_payload', type: 'jsonb', default: {} }) rawPayload!: Record<string, unknown>;
  @Column({ name: 'unmapped_items', type: 'jsonb', default: [] }) unmappedItems!: string[];
  @Column({ name: 'internal_order_id', type: 'uuid', nullable: true }) internalOrderId!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Injectable()
export class ChannelsService {
  constructor(
    @InjectRepository(WaitlistEntity) private readonly waitRepo: Repository<WaitlistEntity>,
    @InjectRepository(ReservationEntity) private readonly resRepo: Repository<ReservationEntity>,
    @InjectRepository(AggregatorOrderEntity) private readonly aggRepo: Repository<AggregatorOrderEntity>,
    @InjectRepository(TableEntity) private readonly tableRepo: Repository<TableEntity>,
    @InjectRepository(MenuItemEntity) private readonly menuRepo: Repository<MenuItemEntity>,
  ) {}

  private guest(body: {guestName:string;phone:string;partySize:number}) {
    const guestName = typeof body?.guestName==='string' ? body.guestName.trim() : '';
    const phone = typeof body?.phone==='string' ? body.phone.replace(/[\s()-]/g,'').replace(/^(?:\+?91)?(\d{10})$/, '$1') : '';
    if (!guestName || guestName.length>120 || !/^\+?\d{7,15}$/.test(phone) ||
        !Number.isInteger(body.partySize) || body.partySize<1 || body.partySize>1000)
      throw new BadRequestException('Enter a guest name, valid phone and party size (1–1000).');
    return {guestName,phone,partySize:body.partySize};
  }

  async joinWaitlist(tenantId:string,outletId:string,body:Pick<WaitlistEntity,'guestName'|'phone'|'partySize'> & Partial<Pick<WaitlistEntity,'preferredSeating'|'specialInstructions'>>) {
    const guest=this.guest(body);
    if(!await publicChannelEnabled(this.waitRepo.manager,tenantId,outletId,'bookings'))throw new BadRequestException('Waitlist unavailable.');
    try {
      return await this.waitRepo.manager.transaction(async manager=>{
        const scope={tenantId,outletId};
        await manager.query('SELECT id FROM outlets WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenantId,outletId]);
        const queuePosition=1+await manager.count(WaitlistEntity,{where:{...scope,status:'waiting'}});
        const number=1+await manager.count(WaitlistEntity,{where:scope});
        const entry=await manager.save(this.waitRepo.create({...scope,...guest,status:'waiting',
          preferredSeating:typeof body.preferredSeating==='string'?body.preferredSeating.slice(0,80):null,
          specialInstructions:typeof body.specialInstructions==='string'?body.specialInstructions.slice(0,500):null,
          token:'W-'+String(number).padStart(3,'0'),estimatedWaitMinutes:queuePosition*12}));
        return {entry,queuePosition,estimatedWaitMinutes:entry.estimatedWaitMinutes};
      });
    } catch(error) {
      if((error as {code?:string}).code==='23505') throw new ConflictException('This phone already has an active waitlist entry.');
      throw error;
    }
  }

  // Read only the selected tab, without billing fields, tenant IDs or duplicate waitlist seats.
  async guestBoard(tenantId: string, outletId: string, history: boolean) {
    const [queue, bookings] = await Promise.all([
      this.waitRepo.query(`
        SELECT w.id, w.guest_name AS "guestName", w.phone, w.party_size AS "partySize",
          w.status, w.token, w.created_at AS "createdAt", w.special_instructions AS "specialInstructions",
          w.assigned_table_id AS "assignedTableId", t.code AS "tableCode"
        FROM waitlist_entries w LEFT JOIN tables t ON t.id=w.assigned_table_id AND t.tenant_id=$1 AND t.outlet_id=$2
        WHERE w.tenant_id=$1 AND w.outlet_id=$2 AND (w.status IN ('waiting','notified')) <> $3
        ORDER BY w.created_at,w.id`,[tenantId,outletId,history]),
      this.resRepo.query(`
        SELECT r.id, r.guest_name AS "guestName", r.phone, r.party_size AS "partySize",
          r.status, r.reserved_at AS "reservedAt", r.expected_duration_minutes AS "expectedDurationMinutes",
          r.special_instructions AS "specialInstructions", r.online_order_id IS NOT NULL AS "online", t.code AS "tableCode"
        FROM reservations r LEFT JOIN tables t ON t.id=r.table_id AND t.tenant_id=$1 AND t.outlet_id=$2
        WHERE r.tenant_id=$1 AND r.outlet_id=$2 AND r.source IS DISTINCT FROM 'waitlist'
          AND (r.status IN ('pending','confirmed')) <> $3
        ORDER BY r.reserved_at,r.id`,[tenantId,outletId,history]),
    ]);
    return {queue,bookings};
  }

  async listWaitlist(tenantId:string,outletId:string) {
    const where={tenantId,outletId};
    const entries=await this.waitRepo.find({where,order:{createdAt:'ASC'}});
    const tables=await this.tableRepo.find({where,select:{id:true,code:true}});
    const codes=new Map(tables.map(t=>[t.id,t.code]));
    return entries.map(e=>({...e,tableCode:e.assignedTableId?codes.get(e.assignedTableId):null}));
  }

  async matchTableForWaitlist(actor:AuthenticatedUser,id:string,status='notified',preferred?:string) {
    return this.waitRepo.manager.transaction(async manager=>{
      const scope={tenantId:actor.tenantId,outletId:actor.outletId};
      const entry=await manager.findOne(WaitlistEntity,{where:{...scope,id},lock:{mode:'pessimistic_write'}});
      if(!entry) throw new NotFoundException('Waitlist entry not found');
      if(entry.status!=='waiting' && entry.status!=='notified') throw new ConflictException('This entry is already closed.');
      if(status==='cancelled'||status==='no_show'||status==='waiting'){
        entry.status=status;
        entry.assignedTableId=null;
        return {entry:await manager.save(entry),matchedTable:null};
      }
      if(status!=='notified' && status!=='seated')throw new BadRequestException('Invalid waitlist change');
      if(status==='seated' && (!entry.assignedTableId || entry.status!=='notified' || (preferred && preferred!==entry.assignedTableId)))
        throw new ConflictException('Match the guest to a table first.');
      const reservedAt=new Date();
      const expectedDurationMinutes=(await readPolicy(manager,scope.outletId))?.slotMinutes??90;
      const table=await bookableTable(manager,scope,reservedAt,entry.partySize,expectedDurationMinutes,
        status==='seated'?entry.assignedTableId!:preferred,id);
      entry.assignedTableId=table.id;
      entry.status=status;
      if(status==='seated'){
        entry.seatedAt=reservedAt;
        const {guestName,phone,partySize}=entry;
        await manager.save(this.resRepo.create({...scope,guestName,phone,partySize,reservedAt,expectedDurationMinutes,
          tableId:table.id,status:'seated',source:'waitlist'}));
      }
      return {entry:await manager.save(entry),matchedTable:table};
    });
  }

  async createReservation(actor: AuthenticatedUser, body: { guestName: string; phone: string; partySize: number; reservedAt: string } & Partial<Pick<ReservationEntity,"tableId"|"occasion"|"email"|"advancePaise"|"specialInstructions"|"source">>) {
    body={...body,...this.guest(body)};
    if(body.tableId)await new ParseUUIDPipe().transform(body.tableId,{type:'body'});
    if(!await publicChannelEnabled(this.resRepo.manager,actor.tenantId,actor.outletId,'bookings'))throw new BadRequestException('This outlet does not support table reservations.');
    if(body.advancePaise!=null && (!Number.isSafeInteger(body.advancePaise)||body.advancePaise<0))throw new BadRequestException('Invalid advance amount');
    if (!body.guestName?.trim() || !body.phone?.trim() || !Number.isInteger(body.partySize) || body.partySize < 1 ||
        !(Date.parse(body.reservedAt) > Date.now())) throw new BadRequestException('Enter a guest, phone, party size and future reservation time');
    return this.resRepo.manager.transaction(async manager => {
      const expectedDurationMinutes=(await readPolicy(manager,actor.outletId))?.slotMinutes ?? 90;
      const table = await bookableTable(manager,actor,new Date(body.reservedAt),body.partySize,expectedDurationMinutes,body.tableId||undefined);
      return manager.save(
      this.resRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        email:body.email||null,occasion:body.occasion||null,specialInstructions:body.specialInstructions||null,
        source:body.source==='waitlist'?'walk_in':body.source||'walk_in',advancePaise:body.advancePaise||0,
        guestName: body.guestName,
        phone: body.phone,
        partySize: body.partySize,
        status:'confirmed',reservedAt: new Date(body.reservedAt), tableId:table.id,expectedDurationMinutes,
      }),
    );
    });
  }

  async listReservations(tenantId: string, outletId: string) {
    const bookings = await this.resRepo.find({ where: { tenantId, outletId }, order: { reservedAt: 'ASC' } });
    const tables = await this.tableRepo.find({where:{tenantId,outletId},select:{id:true,code:true}});
    const codes = new Map(tables.map(t=>[t.id,t.code]));
    return bookings.map(r=>({...r,tableCode:r.tableId ? codes.get(r.tableId) : null}));
  }

  async moveReservation(actor: AuthenticatedUser, id:string, status:string) {
    if (status !== 'cancelled' && status !== 'seated' && status !== 'no_show') throw new BadRequestException('Invalid reservation change');
    return this.resRepo.manager.transaction(async manager=>{
      const scope = {tenantId:actor.tenantId,outletId:actor.outletId};
      const r = await manager.findOne(ReservationEntity,{where:{...scope,id},lock:{mode:'pessimistic_write'}});
      if (!r || r.onlineOrderId || r.status!=='confirmed') throw new BadRequestException('Manage online bookings in Online & QR or refresh the list');
      if(status!=='cancelled' && r.reservedAt.getTime()>Date.now()) throw new BadRequestException('The booking has not started yet');
      if(status==='seated'){
        const table = r.tableId && await manager.findOne(TableEntity,{where:{...scope,id:r.tableId},lock:{mode:'pessimistic_write'}});
        if(!table || table.status!=='free' || table.activeOrderId || table.mergedIntoTableId ||
          r.reservedAt.getTime()+r.expectedDurationMinutes*60000 <= Date.now()) throw new BadRequestException('Booking expired or table unavailable');
      }
      r.status=status;
      return manager.save(r);
    });
  }

  /**
   * Sandbox Swiggy / Zomato webhook ingest: maps incoming item names against
   * tenant menu and surfaces any unmappedItems instead of silently dropping them.
   */
  async receiveAggregatorWebhook(
    tenantId: string,
    outletId: string,
    provider: 'swiggy' | 'zomato' | 'rapido',
    externalOrderId: string,
    items: Array<{ name: string; quantity: number }>,
  ) {
    const existing = await this.aggRepo.findOne({
      where: { tenantId, provider, externalOrderId },
    });
    if (existing) return existing;

    const menu = await this.menuRepo.find({ where: { tenantId } });
    const names = new Set(menu.map((m) => m.name.toLowerCase()));
    const unmappedItems = items
      .filter((i) => !names.has(i.name.toLowerCase()))
      .map((i) => i.name);

    return this.aggRepo.save(
      this.aggRepo.create({
        tenantId,
        outletId,
        provider,
        externalOrderId,
        status: 'pending',
        rawPayload: { items },
        unmappedItems,
      }),
    );
  }

  async listAggregatorOrders(tenantId: string, outletId: string) {
    return this.aggRepo.find({ where: { tenantId, outletId }, order: { createdAt: 'DESC' } });
  }

  async updateAggregatorStatus(
    actor: AuthenticatedUser,
    id: string,
    status: 'accepted' | 'rejected' | 'ready',
  ) {
    const order = await this.aggRepo.findOne({ where: { id, tenantId: actor.tenantId, outletId: actor.outletId } });
    if (!order) throw new NotFoundException('Aggregator order not found');
    if (order.status === status) return order;
    if (!(order.status === 'pending' && ['accepted','rejected'].includes(status)) &&
        !(order.status === 'accepted' && status === 'ready')) throw new BadRequestException('Invalid channel order transition');
    order.status = status;
    return this.aggRepo.save(order);
  }

  getKioskConfig(tenantId: string, outletId: string) {
    return {
      tenantId,
      outletId,
      idleTimeoutSeconds: 60,
      languages: ['English', 'Hindi', 'Tamil', 'Kannada', 'Telugu', 'Marathi', 'Bengali', 'Gujarati', 'Punjabi', 'Malayalam'],
      tokenOnlyModeSupported: true,
    };
  }
}

@Controller('api/v1')
export class ChannelsController {
  constructor(private readonly channelsService: ChannelsService) {}

  @Public()
  @Post('public/waitlist/:tenantId/:outletId')
  joinPublicWaitlist(
    @Param('tenantId',ParseUUIDPipe) tenantId: string,
    @Param('outletId',ParseUUIDPipe) outletId: string,
    @Body() body: { guestName: string; phone: string; partySize: number },
  ) {
    return this.channelsService.joinWaitlist(tenantId, outletId, body);
  }

  @RequirePermissions(PermissionKey.MANAGE_BOOKINGS)
  @Post(['waitlist','growth/waitlist'])
  async addGuest(@CurrentUser() u:AuthenticatedUser,@Body() body:Parameters<ChannelsService['joinWaitlist']>[2]){
    return (await this.channelsService.joinWaitlist(u.tenantId,u.outletId,body)).entry;
  }

  @RequirePermissions(PermissionKey.MANAGE_BOOKINGS)
  @Patch(['waitlist/:id','growth/waitlist/:id'])
  async changeGuest(@CurrentUser() u:AuthenticatedUser,@Param('id',ParseUUIDPipe) id:string,@Body() body:{status:string;tableId?:string}){
    if(!body.status) throw new BadRequestException('Select a status');
    if(body.tableId) await new ParseUUIDPipe().transform(body.tableId,{type:'body'});
    return (await this.channelsService.matchTableForWaitlist(u,id,body.status,body.tableId)).entry;
  }

  @RequirePermissions(PermissionKey.MANAGE_BOOKINGS)
  @Get('waitlist/board')
  board(@CurrentUser() u: AuthenticatedUser, @Query('history') history?: string) {
    return this.channelsService.guestBoard(u.tenantId, u.outletId, history==='1');
  }

  @RequirePermissions(PermissionKey.MANAGE_BOOKINGS)
  @Get(['waitlist','growth/waitlist'])
  listWaitlist(@CurrentUser() u: AuthenticatedUser) {
    return this.channelsService.listWaitlist(u.tenantId, u.outletId);
  }

  @RequirePermissions(PermissionKey.MANAGE_BOOKINGS)
  @Post('waitlist/:id/match-table')
  matchWaitlist(@CurrentUser() u: AuthenticatedUser, @Param('id',ParseUUIDPipe) id: string) {
    return this.channelsService.matchTableForWaitlist(u, id);
  }

  @RequirePermissions(PermissionKey.MANAGE_BOOKINGS)
  @Post(['reservations','growth/reservations'])
  createReservation(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.channelsService.createReservation(u, body);
  }

  @RequirePermissions(PermissionKey.MANAGE_BOOKINGS)
  @Patch(['reservations/:id','growth/reservations/:id'])
  moveReservation(@CurrentUser() u:AuthenticatedUser,@Param('id',ParseUUIDPipe) id:string,@Body('status') status:string){
    return this.channelsService.moveReservation(u,id,status);
  }

  @RequirePermissions(PermissionKey.MANAGE_BOOKINGS)
  @Get(['reservations','growth/reservations'])
  async listReservations(@CurrentUser() u: AuthenticatedUser,@Query('from') from?:string,@Query('to') to?:string) {
    const rows=await this.channelsService.listReservations(u.tenantId,u.outletId);
    return rows.filter(r=>(!from||r.reservedAt.getTime()>=Date.parse(from))&&(!to||r.reservedAt.getTime()<Date.parse(to)));
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Post('aggregators/mock-webhook')
  mockAggregator(
    @CurrentUser() u: AuthenticatedUser,
    @Body() body: { provider: 'swiggy' | 'zomato' | 'rapido'; externalOrderId: string; items: Array<{ name: string; quantity: number }> },
  ) {
    return this.channelsService.receiveAggregatorWebhook(
      u.tenantId,
      u.outletId,
      body.provider,
      body.externalOrderId,
      body.items,
    );
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('aggregators/orders')
  listAgg(@CurrentUser() u: AuthenticatedUser) {
    return this.channelsService.listAggregatorOrders(u.tenantId, u.outletId);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Patch('aggregators/orders/:id/status')
  updateAgg(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body('status') status: 'accepted' | 'rejected' | 'ready',
  ) {
    return this.channelsService.updateAggregatorStatus(u, id, status);
  }

  @RequirePermissions(PermissionKey.MANAGE_DEVICES)
  @Get('kiosk/config')
  kioskConfig(@CurrentUser() u: AuthenticatedUser) {
    return this.channelsService.getKioskConfig(u.tenantId, u.outletId);
  }
}

@Module({
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([
      WaitlistEntity,
      ReservationEntity,
      AggregatorOrderEntity,
      TableEntity,
      MenuItemEntity,
    ]),
  ],
  controllers: [ChannelsController],
  providers: [ChannelsService],
  exports: [ChannelsService],
})
export class ChannelsModule {}
