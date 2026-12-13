import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ActorScope, canAccessTenant } from '../../../shared/auth/actor-scope';
import { BranchService } from '../../branch/services/branch.service';
import { TenantService } from '../../tenant/services/tenant.service';
import type { AuthInstance } from '../../../shared/auth/better-auth';
import { AUTH_INSTANCE } from '../../../shared/auth/auth.tokens';
import { UserEntity } from '../../../shared/auth/entities/user.entity';
import { UpdateUserDto } from '../dto/update-user.dto';
import { UpdateUserStatusDto } from '../dto/update-user-status.dto';
import { UserRepository } from '../repositories/user.repository';
import { UserSecurityRepository } from '../repositories/user-security.repository';
import { UserBranchRepository } from '../repositories/user-branch.repository';
import { TenantUserRepository } from '../repositories/tenant-user.repository';
import { UserSecurityService } from './user-security.service';
import {
  UserBranchWithContext,
  UserDetailContext,
  UserWithContext,
} from '../interfaces/user-context.interface';

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(
    @Inject(AUTH_INSTANCE) private readonly auth: AuthInstance,
    private readonly userRepository: UserRepository,
    private readonly userSecurityRepository: UserSecurityRepository,
    private readonly userBranchRepository: UserBranchRepository,
    private readonly tenantUserRepository: TenantUserRepository,
    private readonly userSecurityService: UserSecurityService,
    private readonly tenantService: TenantService,
    private readonly branchService: BranchService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Create User flow: dedupe email, create the Better Auth user, then (one transaction)
   * user_security + the caller's access writes (membership, scope, role — Dynamic RBAC §8.1.3).
   *
   * The Better Auth user is created through Better Auth's own connection (it cannot share the
   * TypeORM transaction), so the custom-table writes run in a transaction with best-effort
   * compensation if they fail.
   */
  async create(
    input: { email: string; password: string; name: string },
    actorId: string,
    writeAccess: (userId: string, manager: EntityManager) => Promise<void>,
  ): Promise<UserEntity> {
    if (await this.userRepository.existsByEmail(input.email)) {
      throw new ConflictException(`Email "${input.email}" is already registered`);
    }

    const signUp = await this.auth.api.signUpEmail({
      body: { email: input.email, password: input.password, name: input.name },
    });
    const userId = signUp.user.id;

    try {
      await this.dataSource.transaction(async (manager) => {
        await this.userSecurityRepository.save(
          this.userSecurityRepository.create({ userId, createdBy: actorId, updatedBy: actorId }),
          manager,
        );
        await writeAccess(userId, manager);
      });
    } catch (error) {
      await this.rollbackAuthUser(userId);
      throw error;
    }

    return this.findByIdOrThrow(userId);
  }

  async updateProfile(id: string, dto: UpdateUserDto, actor: ActorScope): Promise<UserEntity> {
    await this.findByIdInScopeOrThrow(id, actor);
    await this.userRepository.updateProfile(id, { name: dto.name });
    return this.findByIdOrThrow(id);
  }

  /**
   * Activate / deactivate a user (PATCH /users/:id/status). Plain write: scope and the
   * business rules (self, escalation, access manager) are enforced by `UserAdminService`.
   */
  async updateStatus(
    id: string,
    dto: UpdateUserStatusDto,
    manager?: EntityManager,
  ): Promise<UserEntity> {
    await this.findByIdOrThrow(id, manager);
    await this.userRepository.updateProfile(id, { status: dto.status }, manager);
    return this.findByIdOrThrow(id, manager);
  }

  /**
   * Whether the user is a member of the actor's tenant (BR-D1C-02, Dynamic RBAC BR-BR-01);
   * always true for the platform. Callers translate `false` into 404 (BR-D1C-05).
   */
  async isUserInScope(userId: string, actor: ActorScope): Promise<boolean> {
    if (actor.isPlatform) return true;
    const membership = await this.tenantUserRepository.findByUser(userId);
    return !!membership && membership.tenantId === actor.tenantId;
  }

  /** Users that are in the actor's tenant scope; 404 for missing or out-of-scope users. */
  async findByIdInScopeOrThrow(id: string, actor: ActorScope): Promise<UserEntity> {
    const user = await this.findByIdOrThrow(id);
    if (!(await this.isUserInScope(id, actor))) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  /** Ids of users in the actor's tenant, or `null` for the platform (no restriction). */
  async findUserIdsInScope(actor: ActorScope): Promise<string[] | null> {
    if (actor.isPlatform) return null;
    if (!actor.tenantId) return [];
    const members = await this.tenantUserRepository.findByTenant(actor.tenantId);
    return members.map((member) => member.userId);
  }

  findAll(): Promise<UserEntity[]> {
    return this.userRepository.findAll();
  }

  findByIds(ids: string[]): Promise<UserEntity[]> {
    return this.userRepository.findByIds(ids);
  }

  /**
   * Admin list: every user joined in memory with its security state, tenant (membership) and
   * first scope branch (`null` for ALL_BRANCHES). Branch and tenant names are resolved through
   * their owning services (module-ownership rule), not by cross-module joins.
   */
  async findAllWithContext(actor: ActorScope): Promise<UserWithContext[]> {
    const [allUsers, members, allAssignments, securities, branches, tenants] = await Promise.all([
      this.userRepository.findAll(),
      this.tenantUserRepository.findAll(),
      this.userBranchRepository.findAll(),
      this.userSecurityRepository.findAll(),
      this.branchService.findAllInScope(actor),
      this.tenantService.findAllInScope(actor),
    ]);

    const branchById = new Map(branches.map((branch) => [branch.id, branch]));
    const tenantById = new Map(tenants.map((tenant) => [tenant.id, tenant]));
    const securityByUser = new Map(securities.map((security) => [security.userId, security]));
    const memberByUser = new Map(members.map((member) => [member.userId, member]));
    // Branches in scope only: keeps another tenant's branch names out of the response.
    const assignments = allAssignments.filter((assignment) => branchById.has(assignment.branchId));
    const assignmentsByUser = new Map<string, typeof assignments>();
    for (const assignment of assignments) {
      const list = assignmentsByUser.get(assignment.userId) ?? [];
      list.push(assignment);
      assignmentsByUser.set(assignment.userId, list);
    }
    // Non-platform actors only see members of their tenant (BR-D1C-02).
    const users = actor.isPlatform
      ? allUsers
      : allUsers.filter((user) => memberByUser.get(user.id)?.tenantId === actor.tenantId);

    return users.map((user) => {
      const first = assignmentsByUser.get(user.id)?.[0];
      const member = memberByUser.get(user.id);
      const security = securityByUser.get(user.id) ?? null;
      return {
        user,
        security,
        isLocked: this.userSecurityService.isLocked(security),
        primaryBranch: first ? (branchById.get(first.branchId) ?? null) : null,
        tenant: member ? (tenantById.get(member.tenantId) ?? null) : null,
      };
    });
  }

  /** Admin detail: user + security state + every branch-scope row with names. */
  async findDetail(id: string, actor: ActorScope): Promise<UserDetailContext> {
    const user = await this.findByIdInScopeOrThrow(id, actor);
    const [security, assignments, tenants] = await Promise.all([
      this.userSecurityRepository.findByUserId(id),
      this.userBranchRepository.findByUser(id),
      this.tenantService.findAll(),
    ]);
    const tenantById = new Map(tenants.map((tenant) => [tenant.id, tenant]));

    const branches: UserBranchWithContext[] = [];
    for (const assignment of assignments) {
      const branch = await this.branchService.findByIdOrThrow(assignment.branchId);
      if (!canAccessTenant(actor, branch.tenantId)) continue;
      branches.push({
        assignment,
        branch,
        tenant: tenantById.get(branch.tenantId) ?? null,
      });
    }

    return {
      user,
      security,
      isLocked: this.userSecurityService.isLocked(security),
      branches,
    };
  }

  findByEmail(email: string): Promise<UserEntity | null> {
    return this.userRepository.findByEmail(email);
  }

  /** Login-history context: membership tenant + first scope branch (`null` for ALL_BRANCHES). */
  async getPrimaryBranchContext(
    userId: string,
  ): Promise<{ tenantId: string; branchId: string | null } | null> {
    const membership = await this.tenantUserRepository.findByUser(userId);
    if (!membership) {
      return null;
    }
    const assignments = await this.userBranchRepository.findByUser(userId);
    const first = assignments.find((assignment) => assignment.tenantId === membership.tenantId);
    return { tenantId: membership.tenantId, branchId: first?.branchId ?? null };
  }

  async findByIdOrThrow(id: string, manager?: EntityManager): Promise<UserEntity> {
    const user = await this.userRepository.findById(id, manager);
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  async findBranchIds(userId: string): Promise<string[]> {
    const assignments = await this.userBranchRepository.findByUser(userId);
    return assignments.map((assignment) => assignment.branchId);
  }

  /** Best-effort removal of an orphaned Better Auth user (cascades account/session). */
  private async rollbackAuthUser(userId: string): Promise<void> {
    try {
      await this.dataSource.query('DELETE FROM "user" WHERE id = $1', [userId]);
    } catch (error) {
      this.logger.error(
        `Failed to roll back auth user ${userId} after a failed creation`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
