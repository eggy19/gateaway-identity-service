import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { TenantAuditLogEntity } from '../entities/tenant-audit-log.entity';

export interface AuditLogFilter {
  /** `undefined` = every tenant (platform). */
  readonly tenantId?: string;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly actorUserId?: string;
  /** Only user-entity rows (`USER_ACCESS`, the sole entity type whose id is a user) of these users. */
  readonly userScope?: string[];
  readonly from?: Date;
  readonly to?: Date;
  readonly page: number;
  readonly limit: number;
}

/** Append-only access audit trail (BR-AU-01): insert and read only. */
@Injectable()
export class TenantAuditLogRepository {
  constructor(
    @InjectRepository(TenantAuditLogEntity)
    private readonly repository: Repository<TenantAuditLogEntity>,
  ) {}

  async insert(entry: Partial<TenantAuditLogEntity>, manager?: EntityManager): Promise<void> {
    const repo = manager ? manager.getRepository(TenantAuditLogEntity) : this.repository;
    await repo.save(repo.create(entry));
  }

  findPage(filter: AuditLogFilter): Promise<[TenantAuditLogEntity[], number]> {
    const qb = this.repository.createQueryBuilder('a');
    if (filter.tenantId) qb.andWhere('a.tenantId = :tenantId', { tenantId: filter.tenantId });
    if (filter.entityType)
      qb.andWhere('a.entityType = :entityType', { entityType: filter.entityType });
    if (filter.entityId) qb.andWhere('a.entityId = :entityId', { entityId: filter.entityId });
    if (filter.actorUserId) {
      qb.andWhere('a.actorUserId = :actorUserId', { actorUserId: filter.actorUserId });
    }
    if (filter.userScope) {
      qb.andWhere(`a.entityType = 'USER_ACCESS' AND a.entityId IN (:...userScope)`, {
        userScope: filter.userScope,
      });
    }
    if (filter.from) qb.andWhere('a.createdAt >= :from', { from: filter.from });
    if (filter.to) qb.andWhere('a.createdAt <= :to', { to: filter.to });
    return qb
      .orderBy('a.createdAt', 'DESC')
      .skip((filter.page - 1) * filter.limit)
      .take(filter.limit)
      .getManyAndCount();
  }
}
