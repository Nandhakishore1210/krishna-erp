import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 chars'),
  ACCESS_TTL_MIN: z.coerce.number().int().min(1).max(60).default(15),
  REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(60).default(14),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  PORT: z.coerce.number().default(4000),
  RATE_LOGIN_PER_MIN: z.coerce.number().int().default(10),
  RATE_GLOBAL_PER_MIN: z.coerce.number().int().default(300),
  FEATURE_WHATSAPP: z.enum(['true','false']).default('false').transform(v => v === 'true'),
  WHATSAPP_TOKEN: z.string().optional(), WHATSAPP_PHONE_NUMBER_ID: z.string().optional(), WHATSAPP_TEMPLATE_INVOICE: z.string().default('invoice_receipt'), WHATSAPP_LANG: z.string().default('en'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});
export const cfg = schema.parse(process.env);
export const isProd = cfg.NODE_ENV === 'production';
