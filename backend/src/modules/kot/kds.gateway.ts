import { JwtService } from '@nestjs/jwt';
import { OnGatewayInit, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Namespace } from 'socket.io';
import { AuthService } from '../auth/services/auth.service';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { KotEntity } from './entities/kot.entity';

@WebSocketGateway({
  namespace: '/ws/kds',
  cors: { origin: '*' },
})
export class KdsGateway implements OnGatewayInit {
  constructor(private readonly jwt: JwtService, private readonly auth: AuthService) {}

  @WebSocketServer()
  server!: Namespace;

  afterInit(server: Namespace) {
    server.use(async (client, next) => {
      try {
        const { token, outletId } = client.handshake.auth;
        const claims = await this.jwt.verifyAsync<AuthenticatedUser>(token, {
          secret: process.env.JWT_ACCESS_SECRET || 'change-me-access-secret-rasoios',
        });
        if (!claims.tenantId || !claims.userId) throw new Error();
        const session = await this.auth.resolveSession(claims);
        if (session.roleName === 'qr_display') throw new Error('Display only');
        const user = outletId && outletId !== session.outletId
          ? await this.auth.selectOutlet(session, outletId) : session;
        if (!user.outletId || ![PermissionKey.UPDATE_KDS, PermissionKey.CREATE_ORDER, PermissionKey.SETTLE_BILL]
          .some(p => user.permissions.includes(p))) throw new Error();
        client.data.room = this.roomName(user.tenantId, user.outletId);
        next();
      } catch {
        next(new Error('Kitchen access denied'));
      }
    });
    server.on('connection', client => { void client.join(client.data.room); });
  }

  emitKotEvent(event: 'kot.created' | 'kot.updated' | 'kot.recalled', kot: KotEntity) {
    if (!this.server) return;
    this.server.to(this.roomName(kot.tenantId, kot.outletId)).emit(event, kot);
  }

  private roomName(tenantId: string, outletId: string) {
    return `kds:${tenantId}:${outletId}`;
  }
}
