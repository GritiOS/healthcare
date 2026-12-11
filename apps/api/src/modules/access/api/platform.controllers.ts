import { Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  invitePlatformUserSchema,
  InvitePlatformUserInput,
  platformUserListSchema,
  platformUserSchema,
  supportGrantListSchema,
  supportGrantSchema,
  supportRequestSchema,
  SupportRequestInput,
  updatePlatformUserSchema,
} from '@hms/contracts';
import { PlatformApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { ApiContract, IfMatchVersion, ZBody } from '../../../platform/http';
import { PlatformUsersService } from '../application/platform-users.service';
import { SupportAccessService } from '../application/support-access.service';

const uuid = new ParseUUIDPipe({ errorHttpStatusCode: 404 });

@ApiTags('Platform · Users')
@PlatformApi()
@Controller('api/v1/platform/users')
export class PlatformUsersController {
  constructor(private readonly users: PlatformUsersService) {}

  @Get()
  @RequirePermission('platform.user:view')
  @ApiContract({ summary: 'Platform staff', response: platformUserListSchema })
  async list() {
    return { data: await this.users.list() };
  }

  @Post()
  @RequirePermission('platform.user:create')
  @ApiContract({
    summary: 'Invite a platform user (email with password set-up link)',
    body: invitePlatformUserSchema,
    response: platformUserSchema,
    status: 201,
  })
  async invite(@ZBody(invitePlatformUserSchema) body: InvitePlatformUserInput) {
    return (await this.users.invite(body)).user;
  }

  @Patch(':userId')
  @RequirePermission('platform.user:edit')
  @ApiContract({
    summary: 'Change role or status',
    body: updatePlatformUserSchema,
    response: platformUserSchema,
  })
  update(
    @Param('userId', uuid) userId: string,
    @ZBody(updatePlatformUserSchema)
    body: { role?: 'super_admin' | 'support_admin'; status?: 'active' | 'suspended' },
    @IfMatchVersion() version: number,
  ) {
    return this.users.update(userId, body, version);
  }
}

@ApiTags('Platform · Support access')
@PlatformApi()
@Controller('api/v1/platform')
export class PlatformSupportAccessController {
  constructor(private readonly support: SupportAccessService) {}

  @Post('tenants/:tenantId/support-access')
  @RequirePermission('platform.support:request')
  @ApiContract({
    summary: 'Request time-boxed read-only access to a tenant',
    body: supportRequestSchema,
    response: supportGrantSchema,
    status: 201,
  })
  request(@Param('tenantId', uuid) tenantId: string, @ZBody(supportRequestSchema) body: SupportRequestInput) {
    return this.support.request(tenantId, body);
  }

  @Get('support-access')
  @RequirePermission('platform.support:request')
  @ApiContract({ summary: 'My support access requests', response: supportGrantListSchema })
  async mine() {
    return { data: await this.support.mine() };
  }
}
