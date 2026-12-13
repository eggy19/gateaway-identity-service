import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { TenantUserEntity } from '../entities/tenant-user.entity';

/** Data access for {@link TenantUserEntity} (tenant membership, Dynamic RBAC spec §7.4). */
@Injectable()
export class TenantUserRepository {
  constructor(
    @InjectRepository(TenantUserEntity)
    private readonly repository: Repository<TenantUserEntity>,
  ) {}

  private scoped(manager?: EntityManager): Repository<TenantUserEntity> {
    return manager ? manager.getRepository(TenantUserEntity) : this.repository;
  }

  create(data: Partial<TenantUserEntity>): TenantUserEntity {
    return this.repository.create(data);
  }

  save(entity: TenantUserEntity, manager?: EntityManager): Promise<TenantUserEntity> {
    return this.scoped(manager).save(entity);
  }

  /** The user's live membership (one per user, BR-BR-01), any status. */
  findByUser(userId: string, manager?: EntityManager): Promise<TenantUserEntity | null> {
    return this.scoped(manager).findOne({ where: { userId } });
  }

  findByUsers(userIds: string[]): Promise<TenantUserEntity[]> {
    if (userIds.length === 0) return Promise.resolve([]);
    return this.repository.find({ where: { userId: In(userIds) } });
  }

  findByTenant(tenantId: string): Promise<TenantUserEntity[]> {
    return this.repository.find({ where: { tenantId } });
  }

  findAll(): Promise<TenantUserEntity[]> {
    return this.repository.find();
  }
}
