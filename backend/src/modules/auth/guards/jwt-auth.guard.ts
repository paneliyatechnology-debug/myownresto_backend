import {availableFeatures} from '../constants/feature-access';
import {roleAccess,moduleAccess} from '../../growth/catalog';
import {
  CanActivate,
  ExecutionContext,
  Injectable, HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuthenticatedUser, IS_PUBLIC_KEY } from '../decorators/auth.decorators';
import { AuthService } from '../services/auth.service';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
    private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const authHeader: string | undefined = request.headers?.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing Bearer access token');
    }

    const token = authHeader.slice(7).trim();
    try {
      const payload = await this.jwtService.verifyAsync<AuthenticatedUser>(token, {
        secret: process.env.JWT_ACCESS_SECRET || 'change-me-access-secret-rasoios',
      });
      if (!payload.tenantId || !payload.userId) {
        throw new UnauthorizedException('Invalid token claims');
      }
      request.user = await this.authService.resolveSession(payload);
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      if (!(err instanceof Error) || !['JsonWebTokenError','TokenExpiredError','NotBeforeError'].includes(err.name)) throw err;
      throw new UnauthorizedException('Invalid or expired access token');
    }
    const path=request.path.replace(/\/+/g,'/');
    if(!/^\/api\/v1\/(?:saas\/|auth\/(?:logout|me|refresh)\/?$)/i.test(path)){
      const access=await this.authService.planAccess(request.user.tenantId,path,request.method);
      if(access.status===402)throw new HttpException('Licence expired or payment required. Ask your owner to renew.',402);
      if(access.status===403)throw new HttpException('This feature is unavailable on your plan.',403);
      const features=availableFeatures(access.features,request.user.restrictedMenus);
      if(!moduleAccess(path,request.method,features)||!roleAccess(path,request.method,request.user.permissions))throw new HttpException('Your role cannot use this feature.',403);
      request.user.features=features;
    }
    const outlet = request.headers?.['x-outlet-id'];
    if (outlet && outlet !== request.user.outletId) {
      request.user = {...await this.authService.selectOutlet(request.user, outlet),features:request.user.features};
    }
    return true;
  }
}
