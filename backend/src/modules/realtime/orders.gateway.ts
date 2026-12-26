import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';

@Injectable()
@WebSocketGateway({
  namespace: '/ws/orders',
  cors: { origin: '*' },
})
export class OrdersGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server;

  constructor(private readonly jwt: JwtService) {}

  async handleConnection(@ConnectedSocket() client: Socket) {
    try {
      const token = client.handshake.auth?.token;
      if (typeof token !== 'string' || !token.trim()) {
        throw new Error('Missing access token');
      }
      const user = await this.jwt.verifyAsync<AuthenticatedUser>(token, {
        secret: process.env.JWT_ACCESS_SECRET || 'change-me-access-secret-rasoios',
      });
      if (user.roleName === 'qr_display' || !user.tenantId || !user.userId) {
        throw new Error('Invalid token claims');
      }
      client.data.user = user;
      const requestedOutlet =
        typeof client.handshake.auth?.outletId === 'string' && client.handshake.auth.outletId
          ? client.handshake.auth.outletId
          : user.outletId;
      await client.join(this.roomName(user.tenantId, requestedOutlet));
    } catch {
      client.disconnect(true);
    }
  }

  @SubscribeMessage('joinOutlet')
  async handleJoinOutlet(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { outletId?: string },
  ) {
    const user = client.data?.user as AuthenticatedUser | undefined;
    if (!user?.tenantId) {
      return { error: 'Unauthorized socket' };
    }
    const outletId = payload?.outletId || user.outletId;
    if (!outletId) {
      return { error: 'outletId required' };
    }
    // Leave prior outlet rooms for this tenant so multi-outlet switches stay clean
    for (const room of client.rooms) {
      if (room.startsWith(`orders:${user.tenantId}:`)) {
        await client.leave(room);
      }
    }
    const room = this.roomName(user.tenantId, outletId);
    await client.join(room);
    return { joined: room };
  }

  emitOrderSnapshot(tenantId: string, outletId: string, payload: unknown) {
    if (!this.server) return;
    this.server.to(this.roomName(tenantId, outletId)).emit('order.snapshot', payload);
  }

  emitTableUpdated(tenantId: string, outletId: string, payload: unknown) {
    if (!this.server) return;
    this.server.to(this.roomName(tenantId, outletId)).emit('table.updated', payload);
  }

  emitOrderActivity(tenantId: string, outletId: string, payload: unknown) {
    if (!this.server) return;
    this.server.to(this.roomName(tenantId, outletId)).emit('order.activity', payload);
  }

  emitKotUpdated(tenantId: string, outletId: string, payload: unknown) {
    if (!this.server) return;
    this.server.to(this.roomName(tenantId, outletId)).emit('kot.updated', payload);
  }

  private roomName(tenantId: string, outletId: string) {
    return `orders:${tenantId}:${outletId}`;
  }
}
