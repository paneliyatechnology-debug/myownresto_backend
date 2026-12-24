import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/http-exception.filter';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use(json({ limit: '15mb', verify(req, _res, buffer) { if (req.url?.includes('/booking-webhook') || req.url?.includes('/saas/webhook') || req.url?.includes('/swiggy/webhook')) Object.assign(req, {rawBody:buffer}); } }));
  app.use(urlencoded({ extended: true, limit: '15mb' }));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableCors();

  const swaggerConfig = new DocumentBuilder()
    .setTitle('MyOwnResto API')
    .setDescription('Multi-tenant, offline-first Restaurant POS & Operating System API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3005;
  await app.listen(port);
  console.log(`MyOwnResto API listening on http://localhost:${port} (Swagger: /api/docs)`);
}
bootstrap();
