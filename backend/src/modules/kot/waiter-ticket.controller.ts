import { Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { AuthenticatedUser, CurrentUser, RequirePermissions } from '../auth/decorators/auth.decorators';
import { KotService } from './kot.service';

@Controller('api/v1/waiter/tickets')
export class WaiterTicketController {
  constructor(private readonly tickets: KotService) {}

  @Get(':id')
  @RequirePermissions(PermissionKey.CREATE_ORDER)
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tickets.waiterTicket(user, id);
  }

  @Patch(':id/served')
  @RequirePermissions(PermissionKey.CREATE_ORDER)
  async serve(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    const ticket = await this.tickets.updateStatus(user, id, 'served', true);
    return { id: ticket.id, status: ticket.status };
  }
}
