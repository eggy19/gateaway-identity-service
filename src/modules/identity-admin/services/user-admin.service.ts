import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ActorScope } from '../../../shared/auth/actor-scope';
import { UserEntity } from '../../../shared/auth/entities/user.entity';
import { AccessPolicyService } from '../../role/services/access-policy.service';
import { UpdateUserDto } from '../../user/dto/update-user.dto';
import { UpdateUserStatusDto } from '../../user/dto/update-user-status.dto';
import { UserStatus } from '../../user/enums/user-status.enum';
import { UserDetailContext, UserWithContext } from '../../user/interfaces/user-context.interface';
import { TenantUserRepository } from '../../user/repositories/tenant-user.repository';
import { UserSecurityService } from '../../user/services/user-security.service';
import { UserService } from '../../user/services/user.service';

/**
 * Account status / unlock flows that need RBAC data. Check order: scope 404 -> self 422 ->
 * may manage target 403 -> access manager remains 409 (Dynamic RBAC BR-RL-06, replaces the
 * old "last OWNER" rule).
 */
@Injectable()
export class UserAdminService {
  constructor(
    private readonly userService: UserService,
    private readonly userSecurityService: UserSecurityService,
    private readonly tenantUserRepository: TenantUserRepository,
    private readonly policy: AccessPolicyService,
    private readonly dataSource: DataSource,
  ) {}

  /** GET /users: only users the actor may see (BR-BR-10). */
  async list(actor: ActorScope): Promise<UserWithContext[]> {
    return this.userService.findAllWithContext(actor, await this.policy.findViewableUserIds(actor));
  }

  /** GET /users/:id: outside tenant or branch range = 404 (BR-BR-10). */
  async detail(id: string, actor: ActorScope): Promise<UserDetailContext> {
    await this.userService.findByIdInScopeOrThrow(id, actor);
    await this.policy.assertCanView(actor, id);
    return this.userService.findDetail(id, actor);
  }

  async updateStatus(id: string, dto: UpdateUserStatusDto, actor: ActorScope): Promise<UserEntity> {
    await this.userService.findByIdInScopeOrThrow(id, actor);
    if (dto.status === UserStatus.Inactive && id === actor.userId) {
      throw new UnprocessableEntityException('Anda tidak dapat menonaktifkan akun sendiri');
    }
    const membership = await this.tenantUserRepository.findByUser(id);
    if (id !== actor.userId) {
      await this.policy.assertCanManageUser(actor, id, membership?.tenantId ?? null);
    }
    if (dto.status !== UserStatus.Inactive || !membership) {
      return this.userService.updateStatus(id, dto);
    }

    // Serialised per tenant: the target is re-read after the lock, then the change must
    // leave at least one access manager (409 rolls it back).
    await this.dataSource.transaction(async (manager) => {
      await this.policy.lockTenant(membership.tenantId, manager);
      const current = await this.userService.findByIdOrThrow(id, manager);
      if (current.status === UserStatus.Inactive) return;
      await this.userService.updateStatus(id, dto, manager);
      await this.policy.assertAccessManagerRemains(membership.tenantId, manager);
    });
    return this.userService.findByIdOrThrow(id);
  }

  /** PUT /users/:id: same 403 rules as status/unlock (PB-01); editing oneself stays free. */
  async updateProfile(id: string, dto: UpdateUserDto, actor: ActorScope): Promise<UserEntity> {
    await this.userService.findByIdInScopeOrThrow(id, actor);
    if (id !== actor.userId) {
      const membership = await this.tenantUserRepository.findByUser(id);
      await this.policy.assertCanManageUser(actor, id, membership?.tenantId ?? null);
    }
    return this.userService.updateProfile(id, dto, actor);
  }

  async unlock(id: string, actor: ActorScope): Promise<UserDetailContext> {
    await this.userService.findByIdInScopeOrThrow(id, actor);
    if (id !== actor.userId) {
      const membership = await this.tenantUserRepository.findByUser(id);
      await this.policy.assertCanManageUser(actor, id, membership?.tenantId ?? null);
    }
    await this.userSecurityService.unlock(id, actor.userId);
    return this.userService.findDetail(id, actor);
  }
}
