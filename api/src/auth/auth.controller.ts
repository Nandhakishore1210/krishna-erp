import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { Public } from './guards';
import { ZodPipe, z, uuid } from '../common/zod';
import { cfg, isProd } from '../config';

const loginSchema = z.object({ phone: z.string().regex(/^[0-9+]{8,15}$/), password: z.string().min(1).max(200), businessId: uuid.optional() });
const COOKIE = 'rt';
const cookieOpts = { httpOnly: true, secure: isProd, sameSite: 'strict' as const, path: '/auth', maxAge: cfg.REFRESH_TTL_DAYS * 86400_000 };
const readCookie = (req: any) => /(?:^|;\s*)rt=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];

@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService) {}

  // Browsers get the refresh token as an httpOnly cookie (unreadable by scripts); mobile (x-client: mobile) gets it in the body.
  @Public() @Throttle({ default: { limit: cfg.RATE_LOGIN_PER_MIN, ttl: 60_000 } }) @Post('login') @HttpCode(200)
  async login(@Body(new ZodPipe(loginSchema)) b: z.infer<typeof loginSchema>, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const t = await this.auth.login(b.phone, b.password, b.businessId, { ip: req.ip, ua: req.headers['user-agent'] });
    return this.respond(t, req, res);
  }
  @Public() @Throttle({ default: { limit: 30, ttl: 60_000 } }) @Post('refresh') @HttpCode(200)
  async refresh(@Body() b: { refreshToken?: string }, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const mobile = req.headers['x-client'] === 'mobile';
    const raw = mobile ? b?.refreshToken : readCookie(req);
    if (!raw || typeof raw !== 'string') { res.status(401); return { message: 'Session expired' }; }
    return this.respond(await this.auth.refresh(raw, { ip: req.ip, ua: req.headers['user-agent'] }), req, res);
  }
  @Public() @Post('logout') @HttpCode(204)
  async logout(@Body() b: { refreshToken?: string }, @Req() req: any, @Res({ passthrough: true }) res: any) {
    await this.auth.logout(req.headers['x-client'] === 'mobile' ? b?.refreshToken : readCookie(req));
    res.clearCookie(COOKIE, { path: '/auth' });
  }
  @Get('me') me(@Req() req: any) { const { userId, businessId, role, permissions, cover } = req.ctx; return { id: userId, businessId, role, permissions, cover: cover ?? [] }; }

  private respond(t: any, req: any, res: any) {
    const { refreshToken, ...rest } = t;
    if (req.headers['x-client'] === 'mobile') return { ...rest, refreshToken };
    res.cookie(COOKIE, refreshToken, cookieOpts);
    return rest;
  }
}
