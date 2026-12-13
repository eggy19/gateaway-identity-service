import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { AuditService } from '../../audit/services/audit.service';
import { CreateTemplateDto, RoleStatusDto, UpdateTemplateDto } from '../dto/role-write.dto';
import { RoleEntity } from '../entities/role.entity';
import { RoleScope } from '../enums/role-scope.enum';
import { RoleStatus } from '../enums/role-status.enum';
import { RoleRepository } from '../repositories/role.repository';
import { AccessPolicyService } from './access-policy.service';
import { RoleDetail } from './role.service';

/** CISO role templates (Dynamic RBAC §5.2, BR-TPL-01..04). Changes never reach existing tenants. */
@Injectable()
export class RoleTemplateService {
  constructor(
    private readonly roleRepository: RoleRepository,
    private readonly policy: AccessPolicyService,
    private readonly auditService: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  async findAll(): Promise<RoleDetail[]> {
    const templates = await this.roleRepository.findByScope(RoleScope.Template, null);
    return Promise.all(
      templates.map(async (role) => ({
        role,
        permissions: await this.roleRepository.findPermissionsOfRole(role.id),
      })),
    );
  }

  async create(dto: CreateTemplateDto, actor: ActorScope): Promise<RoleDetail> {
    if (await this.roleRepository.existsGlobalCode(dto.code)) {
      throw new ConflictException(`Kode role "${dto.code}" sudah dipakai`);
    }
    await this.assertNameFree(dto.name, null);
    const permissions = await this.policy.grantablePermissions(dto.permissionIds);
    const role = await this.dataSource.transaction(async (manager) => {
      const saved = await this.roleRepository.save(
        this.roleRepository.create({
          tenantId: null,
          code: dto.code,
          name: dto.name,
          description: dto.description ?? null,
          scope: RoleScope.Template,
          isSystem: false,
          status: RoleStatus.Active,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }),
        manager,
      );
      await this.roleRepository.replacePermissions(
        saved.id,
        dto.permissionIds,
        actor.userId,
        manager,
      );
      await this.audit(
        'TEMPLATE_CREATED',
        saved,
        null,
        permissions.map((p) => p.code),
        actor,
        manager,
      );
      return saved;
    });
    return { role, permissions };
  }

  async update(id: string, dto: UpdateTemplateDto, actor: ActorScope): Promise<RoleDetail> {
    const role = await this.findByIdOrThrow(id);
    await this.assertNameFree(dto.name, role.id);
    const permissions = await this.policy.grantablePermissions(dto.permissionIds);
    await this.dataSource.transaction(async (manager) => {
      const before = await this.roleRepository.findPermissionsOfRole(role.id, manager);
      Object.assign(role, {
        name: dto.name,
        description: dto.description ?? null,
        updatedBy: actor.userId,
      });
      await this.roleRepository.save(role, manager);
      await this.roleRepository.replacePermissions(
        role.id,
        dto.permissionIds,
        actor.userId,
        manager,
      );
      await this.audit(
        'TEMPLATE_UPDATED',
        role,
        before.map((p) => p.code),
        permissions.map((p) => p.code),
        actor,
        manager,
      );
    });
    return { role, permissions };
  }

  /** Inactive templates are not copied to new tenants (BR-TPL-02). */
  async setStatus(id: string, dto: RoleStatusDto, actor: ActorScope): Promise<RoleEntity> {
    const role = await this.findByIdOrThrow(id);
    role.status = dto.status;
    role.updatedBy = actor.userId;
    return this.dataSource.transaction(async (manager) => {
      const saved = await this.roleRepository.save(role, manager);
      await this.audit('TEMPLATE_STATUS_CHANGED', saved, null, null, actor, manager);
      return saved;
    });
  }

  /** BR-TPL-02: called inside the tenant-creation transaction. */
  copyToTenant(tenantId: string, actorId: string, manager: EntityManager): Promise<void> {
    return this.roleRepository.copyTemplatesToTenant(tenantId, actorId, manager);
  }

  private async findByIdOrThrow(id: string): Promise<RoleEntity> {
    const role = await this.roleRepository.findById(id);
    if (!role || role.scope !== RoleScope.Template) {
      throw new NotFoundException(`Role template ${id} not found`);
    }
    return role;
  }

  private audit(
    action: string,
    role: RoleEntity,
    beforePermissions: string[] | null,
    afterPermissions: string[] | null,
    actor: ActorScope,
    manager: EntityManager,
  ): Promise<void> {
    const state = (permissions: string[] | null) => ({
      code: role.code,
      name: role.name,
      status: role.status,
      ...(permissions ? { permissions: [...permissions].sort() } : {}),
    });
    return this.auditService.record(
      {
        tenantId: null,
        actorUserId: actor.userId,
        action,
        entityType: 'ROLE_TEMPLATE',
        entityId: role.id,
        before: beforePermissions ? state(beforePermissions) : null,
        after: state(afterPermissions),
      },
      manager,
    );
  }

  /** BR-TPL: template names are unique too, or copying them into a new tenant fails. */
  private async assertNameFree(name: string, excludeId: string | null): Promise<void> {
    if (await this.roleRepository.existsName(null, name, excludeId)) {
      throw new ConflictException(`Nama template "${name}" sudah dipakai`);
    }
  }
}
