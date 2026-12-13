import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { AccessPolicyService } from './access-policy.service';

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

  beforeEach(() => {
    userRoleRepository = {
      countAccessManagers: jest.fn().mockResolvedValue(1),
      findLiveTenantAssignment: jest.fn().mockResolvedValue({ roleId: 'r-kasir' }),
      holdsPlatformRole: jest.fn().mockResolvedValue(false),
    };
    permissionRepository = { findByIds: jest.fn() };
    roleRepository = { findPermissionsOfRole: jest.fn().mockResolvedValue([]) };
    policy = new AccessPolicyService(
      { lockByIds: jest.fn() } as never,
      userRoleRepository as never,
      permissionRepository as never,
      roleRepository as never,
    );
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
