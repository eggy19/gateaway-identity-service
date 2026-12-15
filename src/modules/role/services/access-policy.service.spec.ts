import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { BranchAccessType } from '../../user/enums/branch-access-type.enum';
import { AccessPolicyService, BRANCH_SCOPE_FORBIDDEN } from './access-policy.service';

describe('AccessPolicyService (BR-RL-03, BR-RL-06..08)', () => {
  const admin: ActorScope = {
    userId: 'adm',
    tenantId: 'tA',
    isPlatform: false,
    roles: ['ADMIN'],
    permissions: ['identity.user.read', 'identity.user_role.assign'],
  };
  const platform: ActorScope = { ...admin, isPlatform: true, permissions: [] };

  let userRoleRepository: {
    countAccessManagers: jest.Mock;
    findLiveTenantAssignment: jest.Mock;
    holdsPlatformRole: jest.Mock;
  };
  let permissionRepository: { findByIds: jest.Mock };
  let roleRepository: { findPermissionsOfRole: jest.Mock };
  let policy: AccessPolicyService;
  let memberships: Record<string, { id?: string; branchAccessType?: BranchAccessType }>;
  let branchesOf: Record<string, string[]>;

  beforeEach(() => {
    userRoleRepository = {
      countAccessManagers: jest.fn().mockResolvedValue(1),
      findLiveTenantAssignment: jest.fn().mockResolvedValue({ roleId: 'r-kasir' }),
      holdsPlatformRole: jest.fn().mockResolvedValue(false),
    };
    permissionRepository = { findByIds: jest.fn() };
    roleRepository = { findPermissionsOfRole: jest.fn().mockResolvedValue([]) };
    // Default: admin ALL, so the pre-existing tests are not branch-restricted.
    memberships = { adm: { branchAccessType: BranchAccessType.All }, target: { id: 'tm' } };
    branchesOf = {};
    policy = new AccessPolicyService(
      { lockByIds: jest.fn() } as never,
      userRoleRepository as never,
      permissionRepository as never,
      roleRepository as never,
      { findByUser: jest.fn((id: string) => Promise.resolve(memberships[id] ?? null)) } as never,
      {
        effectiveBranches: jest.fn((m: { id: string }) =>
          Promise.resolve((branchesOf[m.id] ?? []).map((id) => ({ id }))),
        ),
      } as never,
    );
  });

  describe('assertCanManageUser branch scope (PB-01, BR-BR-09)', () => {
    const setup = (actorType: BranchAccessType, targetType: BranchAccessType) => {
      memberships = {
        adm: { id: 'am', branchAccessType: actorType },
        target: { id: 'tm', branchAccessType: targetType },
      };
    };

    it('SINGLE actor vs target in another branch -> 403', async () => {
      setup(BranchAccessType.Single, BranchAccessType.Single);
      branchesOf = { am: ['JDA'], tm: ['SMT'] };
      await expect(policy.assertCanManageUser(admin, 'target', 'tA')).rejects.toThrow(
        BRANCH_SCOPE_FORBIDDEN,
      );
    });

    it('SINGLE actor vs ALL target (owner) -> 403', async () => {
      setup(BranchAccessType.Single, BranchAccessType.All);
      branchesOf = { am: ['JDA'], tm: ['JDA', 'SMT'] };
      await expect(policy.assertCanManageUser(admin, 'target', 'tA')).rejects.toThrow(
        BRANCH_SCOPE_FORBIDDEN,
      );
    });

    it('MULTIPLE actor vs target whose branches are a subset -> allowed; partly outside -> 403', async () => {
      setup(BranchAccessType.Multiple, BranchAccessType.Single);
      branchesOf = { am: ['JDA', 'SMT'], tm: ['SMT'] };
      await expect(policy.assertCanManageUser(admin, 'target', 'tA')).resolves.toBeUndefined();
      setup(BranchAccessType.Multiple, BranchAccessType.Multiple);
      branchesOf = { am: ['JDA', 'SMT'], tm: ['SMT', 'BKS'] };
      await expect(policy.assertCanManageUser(admin, 'target', 'tA')).rejects.toThrow(
        BRANCH_SCOPE_FORBIDDEN,
      );
    });

    it('actor without membership -> 403', async () => {
      memberships = { target: { id: 'tm', branchAccessType: BranchAccessType.Single } };
      await expect(policy.assertCanManageUser(admin, 'target', 'tA')).rejects.toThrow(
        BRANCH_SCOPE_FORBIDDEN,
      );
    });

    it('target with no effective branch: SINGLE actor 403, ALL actor allowed', async () => {
      setup(BranchAccessType.Single, BranchAccessType.Single);
      branchesOf = { am: ['JDA'], tm: [] };
      await expect(policy.assertCanManageUser(admin, 'target', 'tA')).rejects.toThrow(
        BRANCH_SCOPE_FORBIDDEN,
      );
      setup(BranchAccessType.All, BranchAccessType.Single);
      await expect(policy.assertCanManageUser(admin, 'target', 'tA')).resolves.toBeUndefined();
    });

    it('ALL actor is unrestricted, even over an ALL target', async () => {
      setup(BranchAccessType.All, BranchAccessType.All);
      await expect(policy.assertCanManageUser(admin, 'target', 'tA')).resolves.toBeUndefined();
    });
  });

  it('assertCanGrant: identity.* must be held, operational permissions are free, platform exempt', () => {
    expect(() =>
      policy.assertCanGrant(admin, ['inventory.stock.adjust', 'identity.user.read']),
    ).not.toThrow();
    expect(() => policy.assertCanGrant(admin, ['identity.role.update'])).toThrow(
      ForbiddenException,
    );
    expect(() => policy.assertCanGrant(platform, ['identity.role.update'])).not.toThrow();
  });

  it('assertAccessManagerRemains: 409 when none is left', async () => {
    await expect(policy.assertAccessManagerRemains('tA', {} as never)).resolves.toBeUndefined();
    userRoleRepository.countAccessManagers.mockResolvedValue(0);
    await expect(policy.assertAccessManagerRemains('tA', {} as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('assertNotOwnRole: 403 for the role the actor holds', async () => {
    await expect(policy.assertNotOwnRole(admin, 'r-other', 'tA')).resolves.toBeUndefined();
    await expect(policy.assertNotOwnRole(admin, 'r-kasir', 'tA')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('assertCanManageUser: platform targets and stronger roles are off limits', async () => {
    roleRepository.findPermissionsOfRole.mockResolvedValue([{ code: 'identity.role.delete' }]);
    await expect(policy.assertCanManageUser(admin, 'target', 'tA')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    roleRepository.findPermissionsOfRole.mockResolvedValue([{ code: 'billing.sale.create' }]);
    await expect(policy.assertCanManageUser(admin, 'target', 'tA')).resolves.toBeUndefined();

    userRoleRepository.holdsPlatformRole.mockResolvedValue(true);
    await expect(policy.assertCanManageUser(admin, 'target', 'tA')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(policy.assertCanManageUser(platform, 'target', 'tA')).resolves.toBeUndefined();
  });

  it('grantablePermissions: unknown, inactive or platform permissions -> 422', async () => {
    permissionRepository.findByIds.mockResolvedValue([
      { id: 'p1', isActive: true, isPlatform: false },
    ]);
    await expect(policy.grantablePermissions(['p1'])).resolves.toHaveLength(1);
    await expect(policy.grantablePermissions(['p1', 'unknown'])).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    permissionRepository.findByIds.mockResolvedValue([
      { id: 'p1', isActive: true, isPlatform: true },
    ]);
    await expect(policy.grantablePermissions(['p1'])).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    permissionRepository.findByIds.mockResolvedValue([
      { id: 'p1', isActive: false, isPlatform: false },
    ]);
    await expect(policy.grantablePermissions(['p1'])).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });
});
