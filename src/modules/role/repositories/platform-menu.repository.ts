import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { PlatformMenuEntity } from '../entities/platform-menu.entity';

/** Data access for the CISO menu catalog (Dynamic RBAC §7.1). */
@Injectable()
export class PlatformMenuRepository {
  constructor(
    @InjectRepository(PlatformMenuEntity)
    private readonly repository: Repository<PlatformMenuEntity>,
  ) {}

  private scoped(manager?: EntityManager): Repository<PlatformMenuEntity> {
    return manager ? manager.getRepository(PlatformMenuEntity) : this.repository;
  }

  create(data: Partial<PlatformMenuEntity>): PlatformMenuEntity {
    return this.repository.create(data);
  }

  save(entity: PlatformMenuEntity, manager?: EntityManager): Promise<PlatformMenuEntity> {
    return this.scoped(manager).save(entity);
  }

  /** Every live menu (active and inactive), ordered for tree building. */
  findAll(): Promise<PlatformMenuEntity[]> {
    return this.repository.find({ order: { sortOrder: 'ASC', name: 'ASC' } });
  }

  findById(id: string, manager?: EntityManager): Promise<PlatformMenuEntity | null> {
    return this.scoped(manager).findOne({ where: { id } });
  }

  existsByCode(code: string): Promise<boolean> {
    return this.repository.exists({ where: { code } });
  }

  countChildren(id: string, manager?: EntityManager): Promise<number> {
    return this.scoped(manager).count({ where: { parentId: id } });
  }

  async softDelete(id: string, actorId: string, manager: EntityManager): Promise<void> {
    await this.scoped(manager).update(id, { deletedAt: new Date(), deletedBy: actorId });
  }
}
