import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptInvitationSchema,
  AcceptInvitationInput,
  authStepSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  invitationInfoSchema,
  loginSchema,
  meSchema,
  mfaEnrollSchema,
  mfaVerifySchema,
  resetPasswordSchema,
  selectWorkplaceSchema,
  ssoCallbackSchema,
  ssoStartResultSchema,
  ssoStartSchema,
  SelectWorkplaceInput,
  sessionListSchema,
  tokenResponseSchema,
  totpConfirmSchema,
  totpDisableSchema,
  updateMeSchema,
  workplaceSchema,
} from '@hms/contracts';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { IdentityApi } from '../../../platform/auth';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { ApiContract, Errors, Public, ZBody } from '../../../platform/http';
import { AuthService, ClientMeta } from '../application/auth.service';
import { InvitationsService } from '../application/invitations.service';
import { SessionsService } from '../application/sessions.service';
import { SsoService } from '../application/sso.service';

const COOKIE = 'hms_rt';
const COOKIE_PATH = '/api/v1/auth';
const CSRF_HEADER = 'x-hms-csrf';

const meta = (req: Request): ClientMeta => ({ ip: req.ip, userAgent: req.header('user-agent') ?? undefined });

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.header('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

/** Authentication endpoints (public) and own-account endpoints (any authenticated session). */
@ApiTags('Authentication')
@IdentityApi()
@Controller('api/v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly invitations: InvitationsService,
    private readonly sessions: SessionsService,
    private readonly sso: SsoService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private setRefresh(res: Response, refresh: { token: string; expiresAt: Date } | undefined): void {
    if (!refresh) return;
    res.cookie(COOKIE, refresh.token, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: this.env.COOKIE_SAMESITE,
      path: COOKIE_PATH,
      expires: refresh.expiresAt,
    });
  }

  /** Cookie-authenticated endpoints need a custom header (blocks cross-site forms) and an allowed Origin. */
  private assertCsrf(req: Request): void {
    if (req.header(CSRF_HEADER) !== '1') throw Errors.permissionDenied();
    const origin = req.header('origin');
    if (origin && !this.env.CORS_ORIGINS.includes(origin)) throw Errors.permissionDenied();
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiContract({ summary: 'Sign in with email and password', body: loginSchema, response: authStepSchema })
  async login(
    @ZBody(loginSchema) body: z.infer<typeof loginSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const r = await this.auth.login(body.email, body.password, meta(req));
    this.setRefresh(res, r.refresh);
    return r.step;
  }

  @Public()
  @Post('sso/start')
  @HttpCode(200)
  @ApiContract({
    summary:
      "Start single sign-on with the organization's identity provider, found by the email's domain (R16-20)",
    body: ssoStartSchema,
    response: ssoStartResultSchema,
  })
  ssoStart(@ZBody(ssoStartSchema) body: z.infer<typeof ssoStartSchema>) {
    return this.sso.start(body);
  }

  @Public()
  @Post('sso/callback')
  @HttpCode(200)
  @ApiContract({
    summary:
      "Complete single sign-on with the provider's code; matched to an existing member by email (EN-01)",
    body: ssoCallbackSchema,
    response: authStepSchema,
  })
  async ssoCallback(
    @ZBody(ssoCallbackSchema) body: z.infer<typeof ssoCallbackSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const r = await this.sso.callback(body, meta(req));
    this.setRefresh(res, r.refresh);
    return r.step;
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(200)
  @ApiContract({
    summary: 'Complete sign-in with an authenticator code',
    body: mfaVerifySchema,
    response: authStepSchema,
  })
  async verifyMfa(
    @ZBody(mfaVerifySchema) body: z.infer<typeof mfaVerifySchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const r = await this.auth.verifyMfa(body.mfaToken, body.code, meta(req));
    this.setRefresh(res, r.refresh);
    return r.step;
  }

  @Public()
  @Post('mfa/enroll')
  @HttpCode(200)
  @ApiContract({
    summary: 'Set up the required authenticator app during sign-in',
    body: mfaEnrollSchema,
    response: authStepSchema,
  })
  async enrollMfa(
    @ZBody(mfaEnrollSchema) body: z.infer<typeof mfaEnrollSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const r = await this.auth.enrollMfa(body.enrollmentToken, body.code, meta(req));
    this.setRefresh(res, r.refresh);
    return r.step;
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiContract({
    summary: 'Rotate the refresh cookie and get a new access token (header X-HMS-CSRF: 1)',
    response: tokenResponseSchema,
  })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.assertCsrf(req);
    const token = readCookie(req, COOKIE);
    if (!token) throw Errors.unauthenticated();
    try {
      const r = await this.auth.refresh(token);
      this.setRefresh(res, r.refresh);
      return { accessToken: r.accessToken, expiresIn: r.expiresIn };
    } catch (err) {
      res.clearCookie(COOKIE, { path: COOKIE_PATH });
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiContract({ summary: 'End the session (header X-HMS-CSRF: 1)', status: 204 })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    this.assertCsrf(req);
    const token = readCookie(req, COOKIE);
    const sessionId = token ? await this.sessions.findByRefreshToken(token) : undefined;
    await this.auth.logout(sessionId);
    res.clearCookie(COOKIE, { path: COOKIE_PATH });
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(202)
  @ApiContract({
    summary: 'Email a password reset link (always accepted)',
    body: forgotPasswordSchema,
    status: 202,
  })
  async forgot(@ZBody(forgotPasswordSchema) body: z.infer<typeof forgotPasswordSchema>, @Req() req: Request) {
    await this.auth.forgotPassword(body.email, meta(req));
    return { status: 'accepted' };
  }

  @Public()
  @Post('password/reset')
  @HttpCode(204)
  @ApiContract({
    summary: 'Set a new password with a reset or set-up link',
    body: resetPasswordSchema,
    status: 204,
  })
  async reset(
    @ZBody(resetPasswordSchema) body: z.infer<typeof resetPasswordSchema>,
    @Req() req: Request,
  ): Promise<void> {
    await this.auth.resetPassword(body.token, body.password, meta(req));
  }

  @Public()
  @Post('invitations/inspect')
  @HttpCode(200)
  @ApiContract({
    summary: 'Describe an invitation before accepting it',
    body: z.object({ token: z.string().min(20) }),
    response: invitationInfoSchema,
  })
  inspect(@ZBody(z.object({ token: z.string().min(20) })) body: { token: string }, @Req() req: Request) {
    return this.invitations.inspect(body.token, meta(req));
  }

  @Public()
  @Post('invitations/accept')
  @HttpCode(200)
  @ApiContract({ summary: 'Accept an invitation', body: acceptInvitationSchema })
  accept(@ZBody(acceptInvitationSchema) body: AcceptInvitationInput, @Req() req: Request) {
    return this.invitations.accept(body, meta(req));
  }

  @Get('me')
  @ApiContract({ summary: 'Current user, workplace and permissions', response: meSchema })
  me() {
    return this.auth.me();
  }

  @Patch('me')
  @ApiContract({ summary: 'Update own name or phone', body: updateMeSchema, response: meSchema })
  updateMe(@ZBody(updateMeSchema) body: { name?: string; phone?: string | null }) {
    return this.auth.updateMe(body);
  }

  @Get('workplaces')
  @ApiContract({
    summary: 'Workplaces available to the current user',
    response: z.object({ data: z.array(workplaceSchema) }),
  })
  async workplaces() {
    return { data: await this.auth.workplaces(RequestContextStore.requireUserId()) };
  }

  @Post('workplace')
  @HttpCode(200)
  @ApiContract({
    summary: 'Select or switch workplace; returns a workplace-scoped access token',
    body: selectWorkplaceSchema,
    response: tokenResponseSchema,
  })
  selectWorkplace(@ZBody(selectWorkplaceSchema) body: SelectWorkplaceInput) {
    return this.auth.selectWorkplace(body);
  }

  @Post('password/change')
  @HttpCode(204)
  @ApiContract({
    summary: 'Change own password (other sessions are signed out)',
    body: changePasswordSchema,
    status: 204,
  })
  async change(
    @ZBody(changePasswordSchema) body: z.infer<typeof changePasswordSchema>,
    @Req() req: Request,
  ): Promise<void> {
    await this.auth.changePassword(body.currentPassword, body.newPassword, meta(req));
  }

  @Post('mfa/totp/setup')
  @HttpCode(200)
  @ApiContract({
    summary: 'Start authenticator app set-up',
    response: z.object({ secret: z.string(), otpauthUri: z.string() }),
  })
  totpSetup() {
    return this.auth.totpSetup();
  }

  @Post('mfa/totp/confirm')
  @HttpCode(204)
  @ApiContract({ summary: 'Confirm authenticator app set-up', body: totpConfirmSchema, status: 204 })
  async totpConfirm(@ZBody(totpConfirmSchema) body: { code: string }, @Req() req: Request): Promise<void> {
    await this.auth.totpConfirm(body.code, meta(req));
  }

  @Post('mfa/totp/disable')
  @HttpCode(204)
  @ApiContract({
    summary: 'Remove the authenticator app (not allowed where MFA is required)',
    body: totpDisableSchema,
    status: 204,
  })
  async totpDisable(
    @ZBody(totpDisableSchema) body: { password: string },
    @Req() req: Request,
  ): Promise<void> {
    await this.auth.totpDisable(body.password, meta(req));
  }

  @Get('sessions')
  @ApiContract({ summary: 'Own active sessions', response: sessionListSchema })
  async listSessions() {
    const ctx = RequestContextStore.require();
    const rows = await this.sessions.list(ctx.userId!);
    return {
      data: rows.map((s) => ({
        id: s.id,
        current: s.id === ctx.sessionId,
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
        ip: s.ip,
        userAgent: s.userAgent,
        workplace: s.realm === 'platform' ? 'Platform administration' : s.tenantId,
      })),
    };
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiContract({ summary: 'Sign out one of own sessions', status: 204 })
  async revokeSession(
    @Param('id', new ParseUUIDPipe({ errorHttpStatusCode: 404 })) id: string,
  ): Promise<void> {
    const ctx = RequestContextStore.require();
    const n = await this.sessions.revokeWhere({ userId: ctx.userId!, sessionIds: [id] }, 'user_revoked');
    if (n === 0) throw Errors.notFound('Session');
  }

  @Get('login-events')
  @ApiContract({ summary: 'Own recent sign-in activity' })
  async loginEvents() {
    return { data: await this.auth.loginHistory() };
  }
}
