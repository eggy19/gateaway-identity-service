import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { RoleScope } from '../enums/role-scope.enum';
import { RoleStatus } from '../enums/role-status.enum';
import { RoleService } from './role.service';

describe('RoleService (tenant roles, BR-RL-01..08)', () => {
  const admin: ActorScope = {
    userId: 'adm',
    tenantId: 'tA',
    isPlatform: false,
    roles: ['ADMIN'],
    permissions: [],
  };
  const platform: ActorScope = {
    userId: 'sa',
    tenantId: null,
    isPlatform: true,
    roles: ['SUPER_ADMIN'],
    permissions: [],
  };
  const manager = { tx: true };
  const roleB = {
    id: 'rB',
    tenantId: 'tB',
    scope: RoleScope.Tenant,
    code: 'KASIR',
    name: 'Kasir',
    status: RoleStatus.Active,
  };
  const roleA = {
    id: 'rA',
    tenantId: 'tA',
    scope: RoleScope.Tenant,
    code: 'KASIR',
    name: 'Kasir',
    status: RoleStatus.Active,
  };

  let roleRepository: Record<string, jest.Mock>;
  let userRoleRepository: Record<string, jest.Mock>;
  let policy: Record<string, jest.Mock>;
  let audit: { record: jest.Mock };
  let service: RoleService;

  beforeEach(() => {
    roleRepository = {
      findById: jest.fn((id: string) =>
        Promise.resolve([roleA, roleB].find((r) => r.id === id) ?? null),
      ),
      findByScope: jest.fn().mockResolvedValue([roleA]),
      findPermissionsOfRole: jest.fn().mockResolvedValue([]),
      findCodes: jest.fn().mockResolvedValue(['KASIR', 'GUDANG']),
      existsName: jest.fn().mockResolvedValue(false),
      create: jest.fn((d: object) => ({ id: 'new', ...d })),
      save: jest.fn((e: object) => Promise.resolve(e)),
      replacePermissions: jest.fn(),
    };
    userRoleRepository = {
      countActiveHoldersByRole: jest.fn().mockResolvedValue(new Map([['rA', 2]])),
      countActiveHolders: jest.fn().mockResolvedValue(0),
    };
    policy = {
      grantablePermissions: jest
        .fn()
        .mockResolvedValue([{ id: 'p1', code: 'inventory.stock.read' }]),
      assertCanGrant: jest.fn(),
      assertNotOwnRole: jest.fn(),
      lockTenant: jest.fn(),
      assertAccessManagerRemains: jest.fn(),
    };
    audit = { record: jest.fn() };
    service = new RoleService(
      roleRepository as never,
      userRoleRepository as never,
      policy as never,
      { findByIdOrThrow: jest.fn() } as never,
      audit as never,
      { transaction: jest.fn((cb: (m: unknown) => unknown) => cb(manager)) } as never,
    );
  });

  it('lists the actor tenant roles with holder counts; platform must pass tenantId', async () => {
    await expect(service.findAll(admin)).resolves.toEqual([{ role: roleA, holderCount: 2 }]);
    expect(roleRepository.findByScope).toHaveBeenCalledWith(RoleScope.Tenant, 'tA');
    await expect(service.findAll(platform)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('AC-RL-04: a role of another tenant is 404', async () => {
    await expect(service.findDetail('rB', admin)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('AC-RL-02: creates a tenant role with a code derived from the name', async () => {
    const { role } = await service.create({ name: 'Gudang', permissionIds: ['p1'] }, admin);
    expect(role).toMatchObject({ tenantId: 'tA', code: 'GUDANG_2', scope: RoleScope.Tenant });
    expect(policy.assertCanGrant).toHaveBeenCalledWith(admin, ['inventory.stock.read']);
    expect(roleRepository.replacePermissions).toHaveBeenCalledWith('new', ['p1'], 'adm', manager);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ROLE_CREATED', tenantId: 'tA' }),
      manager,
    );
  });

  it('BR-RL-02: duplicate name -> 409', async () => {
    roleRepository.existsName.mockResolvedValue(true);
    await expect(
      service.create({ name: 'kasir', permissionIds: [] }, admin),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('AC-RL-07: changing the role one holds -> 403', async () => {
    policy.assertNotOwnRole.mockRejectedValue(new ForbiddenException());
    await expect(
      service.update('rA', { name: 'Kasir', permissionIds: [] }, admin),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(roleRepository.save).not.toHaveBeenCalled();
  });

  it('AC-RL-06: update and deactivate check that an access manager remains', async () => {
    await service.update('rA', { name: 'Kasir', permissionIds: ['p1'] }, admin);
    await service.setStatus('rA', { status: RoleStatus.Inactive }, admin);
    expect(policy.assertAccessManagerRemains).toHaveBeenCalledTimes(2);
    expect(policy.lockTenant).toHaveBeenCalledWith('tA', manager);
  });

  it('AC-RL-05: a role held by active users cannot be deleted', async () => {
    userRoleRepository.countActiveHolders.mockResolvedValue(2);
    await expect(service.remove('rA', admin)).rejects.toThrow('Role masih dipakai 2 pengguna');
    userRoleRepository.countActiveHolders.mockResolvedValue(0);
    await service.remove('rA', admin);
    expect(roleRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ deletedBy: 'adm' }),
      manager,
    );
  });

  it('locks the tenant before re-reading the role, and applies BR-RL-08 to its current permissions', async () => {
    roleRepository.findPermissionsOfRole.mockResolvedValue([
      { code: 'identity.role.delete', isActive: true },
    ]);
    await service.setStatus('rA', { status: RoleStatus.Inactive }, admin);

    expect(policy.assertCanGrant).toHaveBeenCalledWith(admin, ['identity.role.delete']);
    const lockedAt = policy.lockTenant.mock.invocationCallOrder[0];
    expect(roleRepository.findById.mock.invocationCallOrder[1]).toBeGreaterThan(lockedAt);
  });

  it('a weaker manager cannot disable or empty a stronger role (403)', async () => {
    roleRepository.findPermissionsOfRole.mockResolvedValue([
      { code: 'identity.role.delete', isActive: true },
    ]);
    policy.assertCanGrant.mockImplementation((_a: unknown, codes: string[]) => {
      if (codes.includes('identity.role.delete')) throw new ForbiddenException();
    });
    await expect(
      service.setStatus('rA', { status: RoleStatus.Inactive }, admin),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.remove('rA', admin)).rejects.toBeInstanceOf(ForbiddenException);
    expect(roleRepository.save).not.toHaveBeenCalled();
  });
});
