import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { buildPaginated, PaginatedResult } from '../../../shared/responses/paginated';
import { AuditLogQueryDto } from '../dto/audit-log-query.dto';
import { TenantAuditLogEntity } from '../entities/tenant-audit-log.entity';
import { TenantAuditLogRepository } from '../repositories/tenant-audit-log.repository';

export interface AuditEntry {
  readonly tenantId: string | null;
  readonly actorUserId: string;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly before?: Record<string, unknown> | null;
  readonly after?: Record<string, unknown> | null;
  readonly requestId?: string | null;
}

/** Access-management audit trail (Dynamic RBAC BR-AU-01..03). */
@Injectable()
export class AuditService {
  constructor(private readonly repository: TenantAuditLogRepository) {}

  /** Pass the changing transaction's manager: a failed insert rolls the change back (BR-AU-02). */
  record(entry: AuditEntry, manager?: EntityManager): Promise<void> {
    return this.repository.insert(
      {
        ...entry,
        before: entry.before ?? null,
        after: entry.after ?? null,
        requestId: entry.requestId ?? null,
      },
      manager,
    );
  }

  /**
   * Own tenant only; the platform may filter by `tenantId` or see all (BR-AU-03). `userScope`
   * (BR-BR-10) = the user ids a branch-limited actor may see: only user-entity rows of those
   * users are returned, company-level rows are hidden; `null` = unrestricted.
   */
  async list(
    query: AuditLogQueryDto,
    actor: ActorScope,
    userScope: string[] | null = null,
  ): Promise<PaginatedResult<TenantAuditLogEntity>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    if ((!actor.isPlatform && !actor.tenantId) || userScope?.length === 0) {
      return buildPaginated([], 0, page, limit);
    }
    const [items, total] = await this.repository.findPage({
      tenantId: actor.isPlatform ? query.tenantId : (actor.tenantId ?? undefined),
      entityType: query.entityType,
      entityId: query.entityId,
      actorUserId: query.actorUserId,
      userScope: userScope ?? undefined,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      page,
      limit,
    });
    return buildPaginated(items, total, page, limit);
  }
}
