import { Controller, Get, Query } from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { Actor } from '../../../shared/auth/decorators/actor.decorator';
import { RequirePermission } from '../../../shared/auth/decorators/require-permission.decorator';
import { PaginatedResult } from '../../../shared/responses/paginated';
import { AccessPolicyService } from '../../role/services/access-policy.service';
import { AuditLogQueryDto } from '../dto/audit-log-query.dto';
import { TenantAuditLogEntity } from '../entities/tenant-audit-log.entity';
import { AuditService } from '../services/audit.service';

@Controller('audit-logs')
export class AuditLogController {
  constructor(
    private readonly auditService: AuditService,
    private readonly policy: AccessPolicyService,
  ) {}

  @Get()
  @RequirePermission('identity.audit_log.read')
  async findAll(
    @Query() query: AuditLogQueryDto,
    @Actor() actor: ActorScope,
  ): Promise<PaginatedResult<TenantAuditLogEntity>> {
    // BR-BR-10: a branch-limited actor reads only the audit rows of users it may see.
    const userScope = (await this.policy.isBranchLimited(actor))
      ? await this.policy.findViewableUserIds(actor)
      : null;
    return this.auditService.list(query, actor, userScope);
  }
}
