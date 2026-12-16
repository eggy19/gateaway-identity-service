import {
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { RoleStatus } from '../../role/enums/role-status.enum';
import { BranchAccessType } from '../../user/enums/branch-access-type.enum';
import { TenantUserStatus } from '../../user/enums/tenant-user-status.enum';
import { UserAccessService } from './user-access.service';
import { UserAccessWriter } from './user-access.writer';

describe('UserAccessService (BR-BR-03..05, BR-RL-06..08)', () => {
  const manager = { tx: true };
  const allAdmin: ActorScope = {
    userId: 'adm',
    tenantId: 'tA',
    isPlatform: false,
    roles: ['ADMIN'],
    permissions: ['identity.user_role.assign'],
  };
  const branches = [
    { id: 'smt', code: 'SMT', name: 'Sumatra', tenantId: 'tA', deletedAt: null },
    { id: 'jda', code: 'JDA', name: 'Juanda', tenantId: 'tA', deletedAt: null },
    { id: 'other', code: 'X', name: 'X', tenantId: 'tB', deletedAt: null },
  ];
  const access = (type: BranchAccessType, branchIds: string[]) => ({
    roleId: 'r-kasir',
    branchAccessType: type,
    branchIds,
  });

  let deps: Record<string, Record<string, jest.Mock>>;
  let actorBranchAccess: BranchAccessType;
  let service: UserAccessService;

  beforeEach(() => {
    actorBranchAccess = BranchAccessType.All;
    const membership = {
      userId: 'target',
      tenantId: 'tA',
      branchAccessType: BranchAccessType.Single,
      status: TenantUserStatus.Active,
    };
    deps = {
      userService: {
        findByIdInScopeOrThrow: jest.fn().mockResolvedValue({ id: 'target' }),
        create: jest.fn((_dto, _actor, write: (id: string, m: unknown) => Promise<void>) =>
          write('new-user', manager).then(() => ({ id: 'new-user' })),
        ),
      },
      tenantUserRepository: {
        findByUser: jest.fn().mockResolvedValue(membership),
        create: jest.fn((d: object) => d),
        save: jest.fn((e: object) => Promise.resolve(e)),
      },
      userBranchRepository: {
        findByUser: jest.fn().mockResolvedValue([{ id: 'ub1', branchId: 'smt', tenantId: 'tA' }]),
        softDelete: jest.fn(),
        create: jest.fn((d: object) => d),
        save: jest.fn(),
      },
      userRoleRepository: {
        findLiveTenantAssignment: jest
          .fn()
          .mockResolvedValue({ role: { id: 'r-old', code: 'OLD', name: 'Old' } }),
        softDeleteTenantAssignments: jest.fn(),
        create: jest.fn((d: object) => d),
        save: jest.fn(),
      },
      roleService: {
        findDetailForGrant: jest.fn().mockResolvedValue({
          role: { id: 'r-kasir', tenantId: 'tA', status: RoleStatus.Active },
          permissions: [{ code: 'billing.sale.create' }],
        }),
      },
      policy: {
        assertCanGrant: jest.fn(),
        assertCanManageUser: jest.fn(),
        lockTenant: jest.fn(),
        assertAccessManagerRemains: jest.fn(),
      },
      activeContextService: {
        resolve: jest.fn(() =>
          Promise.resolve({
            context: { branchAccessType: actorBranchAccess },
            effectiveBranches: [{ id: 'smt' }],
          }),
        ),
        effectiveBranches: jest.fn().mockResolvedValue([]),
      },
      branchService: {
        findByIdsWithDeleted: jest.fn((ids: string[]) =>
          Promise.resolve(branches.filter((b) => ids.includes(b.id))),
        ),
      },
      tenantService: { findActiveByIdOrThrow: jest.fn() },
      auditService: { record: jest.fn() },
    };
    service = new UserAccessService(
      deps.userService as never,
      deps.tenantUserRepository as never,
      deps.userBranchRepository as never,
      deps.userRoleRepository as never,
      deps.roleService as never,
      deps.policy as never,
      deps.activeContextService as never,
      deps.branchService as never,
      deps.tenantService as never,
      deps.auditService as never,
      new UserAccessWriter(
        deps.tenantUserRepository as never,
        deps.userBranchRepository as never,
        deps.userRoleRepository as never,
      ),
      { transaction: jest.fn((cb: (m: unknown) => unknown) => cb(manager)) } as never,
    );
  });

  it.each([
    [BranchAccessType.Single, ['smt', 'jda']],
    [BranchAccessType.Multiple, ['smt']],
    [BranchAccessType.All, ['smt']],
  ])('AC-BR-01: %s with %j -> 422', async (type, ids) => {
    await expect(
      service.updateAccess('target', access(type, ids), allAdmin),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('AC-BR-02: a branch of another tenant -> 404, nothing written', async () => {
    await expect(
      service.updateAccess('target', access(BranchAccessType.Multiple, ['smt', 'other']), allAdmin),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(deps.tenantUserRepository.save).not.toHaveBeenCalled();
  });

  it("AC-RL-07: changing one's own access -> 403", async () => {
    await expect(
      service.updateAccess('adm', access(BranchAccessType.Single, ['smt']), allAdmin),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('BR-BR-05: a SINGLE/MULTIPLE manager may only grant own branches and never ALL', async () => {
    actorBranchAccess = BranchAccessType.Single;
    await expect(
      service.updateAccess('target', access(BranchAccessType.Single, ['jda']), allAdmin),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.updateAccess('target', access(BranchAccessType.All, []), allAdmin),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.updateAccess('target', access(BranchAccessType.Single, ['smt']), allAdmin),
    ).resolves.toBeDefined();
  });

  it('replaces role + scope in one locked transaction and audits before/after', async () => {
    await service.updateAccess(
      'target',
      access(BranchAccessType.Multiple, ['smt', 'jda']),
      allAdmin,
    );

    expect(deps.policy.lockTenant).toHaveBeenCalledWith('tA', manager);
    expect(deps.userBranchRepository.softDelete).toHaveBeenCalledWith([], 'adm', manager);
    expect(deps.userBranchRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ branchId: 'jda', tenantId: 'tA' }),
      manager,
    );
    expect(deps.userRoleRepository.softDeleteTenantAssignments).toHaveBeenCalledWith(
      'target',
      'tA',
      'adm',
      manager,
    );
    expect(deps.userRoleRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ roleId: 'r-kasir', tenantId: 'tA', branchId: null }),
      manager,
    );
    expect(deps.policy.assertAccessManagerRemains).toHaveBeenCalledWith('tA', manager);
    expect(deps.auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'USER_ACCESS_CHANGED', entityId: 'target' }),
      manager,
    );
  });

  it('ALL_BRANCHES removes every scope row (BR-BR-03)', async () => {
    await service.updateAccess('target', access(BranchAccessType.All, []), allAdmin);
    expect(deps.userBranchRepository.softDelete).toHaveBeenCalledWith(['ub1'], 'adm', manager);
  });

  it('an inactive role cannot be granted (422)', async () => {
    deps.roleService.findDetailForGrant.mockResolvedValue({
      role: { id: 'r-kasir', tenantId: 'tA', status: RoleStatus.Inactive },
      permissions: [],
    });
    await expect(
      service.updateAccess('target', access(BranchAccessType.Single, ['smt']), allAdmin),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('createUser needs identity.user_role.assign and writes membership + scope + role', async () => {
    const dto = {
      email: 'k@x.test',
      password: 'password123',
      name: 'K',
      ...access(BranchAccessType.Single, ['smt']),
    };
    await expect(service.createUser(dto, { ...allAdmin, permissions: [] })).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    deps.userBranchRepository.findByUser.mockResolvedValue([]);
    await expect(service.createUser(dto, allAdmin)).resolves.toEqual({ id: 'new-user' });
    expect(deps.tenantUserRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tA',
        userId: 'new-user',
        branchAccessType: BranchAccessType.Single,
      }),
      manager,
    );
    expect(deps.userRoleRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'new-user', roleId: 'r-kasir' }),
      manager,
    );
    expect(deps.auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'USER_CREATED' }),
      manager,
    );
  });

  it('checks role, scope and target only after taking the tenant lock', async () => {
    await service.updateAccess('target', access(BranchAccessType.Single, ['smt']), allAdmin);
    const lockedAt = deps.policy.lockTenant.mock.invocationCallOrder[0];
    expect(deps.roleService.findDetailForGrant.mock.invocationCallOrder[0]).toBeGreaterThan(
      lockedAt,
    );
    expect(deps.policy.assertCanManageUser.mock.invocationCallOrder[0]).toBeGreaterThan(lockedAt);
    expect(deps.branchService.findByIdsWithDeleted.mock.invocationCallOrder[0]).toBeGreaterThan(
      lockedAt,
    );
  });
});
