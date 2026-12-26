import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConnectedSocket, OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { AuthenticatedUser } from './decorators/auth.decorators';

@Injectable()
@WebSocketGateway({ namespace: '/ws/access', cors: { origin: '*' } })
export class AccessGateway implements OnGatewayConnection {
  @WebSocketServer() private server!: Server;
  constructor(private readonly jwt: JwtService) {}

  async handleConnection(@ConnectedSocket() client: Socket) {
    try {
      const token = client.handshake.auth?.token;
      if (typeof token !== 'string') throw new Error('Missing token');
      const user = await this.jwt.verifyAsync<AuthenticatedUser>(token, {
        secret: process.env.JWT_ACCESS_SECRET || 'change-me-access-secret-rasoios',
      });
      if (user.roleName === 'qr_display' || !user.tenantId || !user.userId) throw new Error('Invalid token');
      await client.join(`tenant:${user.tenantId}`);
      await client.join(`staff:${user.tenantId}:${user.userId}`);
    } catch {
      client.disconnect(true);
    }
  }

  staffAlert(tenantId:string,userId:string,alert:unknown) {
    this.server?.to(`staff:${tenantId}:${userId}`).emit('staff.alert',alert);
  }

  notifyOutletType(tenantId: string, id: string, outletType: string) {
    this.server?.to(`tenant:${tenantId}`).emit('outlet.type.changed', { id, outletType });
  }

  notifyTenant(tenantId: string) {
    this.server?.to(`tenant:${tenantId}`).emit('access.changed');
  }
}
