import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { cfg } from './config';

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.set('trust proxy', 1);                    // behind one reverse proxy (nginx/Caddy) so req.ip and rate limits are per client
  app.disable('x-powered-by');
  app.use(helmet());
  app.useBodyParser('json', { limit: '256kb' });
  const origins = cfg.CORS_ORIGINS.split(',').map(s => s.trim());
  app.enableCors({ origin: origins, credentials: true, methods: ['GET', 'POST', 'PATCH'], allowedHeaders: ['Content-Type', 'Authorization', 'X-Client'] });
  return app;
}
