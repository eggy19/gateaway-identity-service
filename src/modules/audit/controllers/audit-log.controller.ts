import { Controller, Get, Query } from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { Actor } from '../../../shared/auth/decorators/actor.decorator';
import { RequirePermission } from '../../../shared/auth/decorators/require-permission.decorator';
import { PaginatedResult } from '../../../shared/responses/paginated';
import { AuditLogQueryDto } from '../dto/audit-log-query.dto';
import { TenantAuditLogEntity } from '../entities/tenant-audit-log.entity';
import { AuditService } from '../services/audit.service';

@Controller('audit-logs')
export class AuditLogController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @RequirePermission('identity.audit_log.read')
  findAll(
    @Query() query: AuditLogQueryDto,
    @Actor() actor: ActorScope,
  ): Promise<PaginatedResult<TenantAuditLogEntity>> {
    return this.auditService.list(query, actor);
  }
}
