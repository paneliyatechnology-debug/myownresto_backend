import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import compression = require('compression');
import { map } from 'rxjs';

// Honor Accept-Encoding for sizable JSON responses. Keep credentials out of compressed bodies.
export const compressApiResponses = compression({
  threshold: 1024,
  filter(req, res) {
    return req.originalUrl.startsWith('/api/v1/') &&
      !/^\/api\/v1\/(auth|payments|public|saas)(\/|\?|$)/.test(req.originalUrl) &&
      res.statusCode < 400 && compression.filter(req, res);
  },
});

@Injectable()
export class MinimalWriteResponse implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) ||
        request.get('Prefer') !== 'return=minimal') return next.handle();

    // Only opt-in actions that don't read their result use this. Errors pass to the normal filter.
    return next.handle().pipe(map(result => {
      const response = http.getResponse<Response>();
      if (response.headersSent || response.statusCode >= 300 || result?.ok === false) return result;
      response.setHeader('Preference-Applied', 'return=minimal');
      response.status(204);
      return undefined;
    }));
  }
}
