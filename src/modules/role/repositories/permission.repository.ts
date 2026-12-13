import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { PermissionEntity } from '../entities/permission.entity';

/** Data access for the CISO permission catalog (Dynamic RBAC §7.2). Never hard-deleted. */
@Injectable()
export class PermissionRepository {
  constructor(
    @InjectRepository(PermissionEntity)
    private readonly repository: Repository<PermissionEntity>,
  ) {}

  private scoped(manager?: EntityManager): Repository<PermissionEntity> {
    return manager ? manager.getRepository(PermissionEntity) : this.repository;
  }

  create(data: Partial<PermissionEntity>): PermissionEntity {
    return this.repository.create(data);
  }

  save(entity: PermissionEntity, manager?: EntityManager): Promise<PermissionEntity> {
    return this.scoped(manager).save(entity);
  }

  /** Every live permission (active and inactive), ordered inside each menu. */
  findAll(): Promise<PermissionEntity[]> {
    return this.repository.find({ order: { sortOrder: 'ASC', code: 'ASC' } });
  }

  findById(id: string, manager?: EntityManager): Promise<PermissionEntity | null> {
    return this.scoped(manager).findOne({ where: { id } });
  }

  findByIds(ids: string[], manager?: EntityManager): Promise<PermissionEntity[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.scoped(manager).find({ where: { id: In(ids) } });
  }

  existsByCode(code: string): Promise<boolean> {
    return this.repository.exists({ where: { code }, withDeleted: true });
  }

  countByMenu(menuId: string, manager?: EntityManager): Promise<number> {
    return this.scoped(manager).count({ where: { menuId } });
  }
}
