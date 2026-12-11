import { Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { signupSchema, SignupInput } from '@hms/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { IdentityApi } from '../../../platform/auth';
import { ENV, Env } from '../../../platform/config';
import { hashToken } from '../../../platform/crypto';
import { ApiContract, Public, RateLimitService, ZBody } from '../../../platform/http';
import { TenantsService } from '../application/tenants.service';

const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'org';

/**
 * Self-service sign-up (SAAS-01, SR-12): creates the organization with a trial and emails the owner an invitation.
 * The organization is usable only after the owner accepts, which verifies the email address.
 */
@ApiTags('Sign-up')
@IdentityApi()
@Controller('api/v1/signup')
export class SignupController {
  constructor(
    private readonly tenants: TenantsService,
    private readonly rateLimit: RateLimitService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Post()
  @HttpCode(202)
  @ApiContract({
    summary: 'Start a free trial; the owner receives an invitation email',
    body: signupSchema,
    response: z.object({ status: z.literal('accepted') }),
    status: 202,
  })
  async signup(@ZBody(signupSchema) body: SignupInput, @Req() req: Request) {
    await this.rateLimit.consume(`signup:ip:${req.ip ?? 'unknown'}`, 5 * this.env.AUTH_IP_LIMIT_FACTOR, 3600);
    await this.rateLimit.consume(`signup:email:${hashToken(body.ownerEmail.toLowerCase())}`, 3, 86_400);
    const clinic = ['individual_doctor', 'small_clinic', 'multispecialty_clinic'].includes(
      body.customerCategory,
    );
    const address = {
      line1: body.addressLine1,
      city: body.city,
      state: body.state,
      postalCode: body.postalCode,
      country: 'IN',
    };
    await this.tenants.register({
      slug: `${slugify(body.organizationName)}-${Math.random().toString(36).slice(2, 8)}`,
      customerCategory: body.customerCategory,
      organization: {
        legalName: body.organizationName,
        displayName: body.organizationName,
        contactEmail: body.ownerEmail,
        contactPhone: body.contactPhone,
        address,
      },
      hospital: { code: 'MAIN', name: body.organizationName },
      branch: {
        code: 'MAIN-1',
        name: clinic ? 'Main clinic' : 'Main campus',
        type: clinic ? 'clinic' : 'hospital',
        address,
      },
      owner: { name: body.ownerName, email: body.ownerEmail },
    });
    return { status: 'accepted' as const };
  }
}
