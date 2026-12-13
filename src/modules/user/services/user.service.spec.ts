import { ConflictException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import type { AuthInstance } from '../../../shared/auth/better-auth';
import { BranchService } from '../../branch/services/branch.service';
import { TenantService } from '../../tenant/services/tenant.service';
import { UserSecurityEntity } from '../entities/user-security.entity';
import { TenantUserRepository } from '../repositories/tenant-user.repository';
import { UserRepository } from '../repositories/user.repository';
import { UserBranchRepository } from '../repositories/user-branch.repository';
import { UserSecurityRepository } from '../repositories/user-security.repository';
import { UserSecurityService } from './user-security.service';
import { UserService } from './user.service';

describe('UserService.create', () => {
  let signUpEmail: jest.Mock;
  let userRepository: { existsByEmail: jest.Mock; findById: jest.Mock };
  let userSecurityRepository: { create: jest.Mock; save: jest.Mock };
  let dataSource: { transaction: jest.Mock; query: jest.Mock };
  let service: UserService;
  const input = { email: 'a@b.com', password: 'password123', name: 'Alice' };

  beforeEach(() => {
    signUpEmail = jest.fn().mockResolvedValue({ user: { id: 'user-1' } });
    userRepository = {
      existsByEmail: jest.fn().mockResolvedValue(false),
      findById: jest.fn().mockResolvedValue({ id: 'user-1' }),
    };
    userSecurityRepository = {
      create: jest.fn((d: Partial<UserSecurityEntity>) => d),
      save: jest.fn(),
    };
    dataSource = {
      transaction: jest.fn((cb: (m: unknown) => unknown) => cb({ tx: true })),
      query: jest.fn(),
    };
    service = new UserService(
      { api: { signUpEmail } } as unknown as AuthInstance,
      userRepository as unknown as UserRepository,
      userSecurityRepository as unknown as UserSecurityRepository,
      {} as UserBranchRepository,
      {} as TenantUserRepository,
      {} as UserSecurityService,
      {} as TenantService,
      {} as BranchService,
      dataSource as unknown as DataSource,
    );
  });

  it('rejects a duplicate email before creating an auth user', async () => {
    userRepository.existsByEmail.mockResolvedValue(true);
    await expect(service.create(input, 'actor', jest.fn())).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(signUpEmail).not.toHaveBeenCalled();
  });

  it('writes user_security and the caller access writes in one transaction', async () => {
    const writeAccess = jest.fn();
    const result = await service.create(input, 'actor', writeAccess);

    expect(result.id).toBe('user-1');
    expect(userSecurityRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', createdBy: 'actor' }),
      { tx: true },
    );
    expect(writeAccess).toHaveBeenCalledWith('user-1', { tx: true });
  });

  it('rolls back the auth user when the access writes fail', async () => {
    const writeAccess = jest.fn().mockRejectedValue(new Error('db failure'));
    await expect(service.create(input, 'actor', writeAccess)).rejects.toThrow('db failure');
    expect(dataSource.query).toHaveBeenCalledWith('DELETE FROM "user" WHERE id = $1', ['user-1']);
  });
});

describe('UserService tenant scope (membership based, Dynamic RBAC BR-BR-01)', () => {
  const platform: ActorScope = {
    userId: 'sa',
    tenantId: null,
    isPlatform: true,
    roles: [],
    permissions: [],
  };
  const adminA: ActorScope = {
    userId: 'adm',
    tenantId: 'tA',
    isPlatform: false,
    roles: ['ADMIN'],
    permissions: [],
  };
  const user = (id: string) => ({ id, name: id, email: `${id}@x.test` });
  const member = (userId: string, tenantId: string) => ({ userId, tenantId });
  const members = [member('uA', 'tA'), member('uOwner', 'tA'), member('uB', 'tB')];

  let tenantUserRepository: { findByUser: jest.Mock; findByTenant: jest.Mock; findAll: jest.Mock };
  let service: UserService;

  beforeEach(() => {
    tenantUserRepository = {
      findByUser: jest.fn((id: string) =>
        Promise.resolve(members.find((m) => m.userId === id) ?? null),
      ),
      findByTenant: jest.fn((t: string) =>
        Promise.resolve(members.filter((m) => m.tenantId === t)),
      ),
      findAll: jest.fn().mockResolvedValue(members),
    };
    service = new UserService(
      {} as unknown as AuthInstance,
      {
        findAll: jest.fn().mockResolvedValue(['uA', 'uOwner', 'uB', 'uNone'].map(user)),
        findById: jest.fn((id: string) => Promise.resolve(user(id))),
      } as unknown as UserRepository,
      {
        findAll: jest.fn().mockResolvedValue([]),
        findByUserId: jest.fn().mockResolvedValue(null),
      } as unknown as UserSecurityRepository,
      {
        // uOwner is ALL_BRANCHES: no scope rows.
        findAll: jest.fn().mockResolvedValue([{ userId: 'uA', branchId: 'bA', tenantId: 'tA' }]),
        findByUser: jest.fn().mockResolvedValue([]),
      } as unknown as UserBranchRepository,
      tenantUserRepository as unknown as TenantUserRepository,
      { isLocked: jest.fn().mockReturnValue(false) } as unknown as UserSecurityService,
      {
        findAllInScope: jest.fn().mockResolvedValue([{ id: 'tA' }]),
        findAll: jest.fn().mockResolvedValue([]),
      } as unknown as TenantService,
      {
        findAllInScope: jest.fn().mockResolvedValue([{ id: 'bA', tenantId: 'tA' }]),
      } as unknown as BranchService,
      {} as unknown as DataSource,
    );
  });

  it('lists the members of the actor tenant, including ALL_BRANCHES members without scope rows', async () => {
    const result = await service.findAllWithContext(adminA);
    expect(result.map((item) => item.user.id)).toEqual(['uA', 'uOwner']);
    expect(result[0].primaryBranch).toEqual({ id: 'bA', tenantId: 'tA' });
    expect(result[1].primaryBranch).toBeNull();
    expect(result[1].tenant).toEqual({ id: 'tA' });
  });

  it('lists every user for the platform actor', async () => {
    const result = await service.findAllWithContext(platform);
    expect(result).toHaveLength(4);
  });

  it('reports a user of another tenant as 404', async () => {
    await expect(service.findByIdInScopeOrThrow('uOwner', adminA)).resolves.toMatchObject({
      id: 'uOwner',
    });
    await expect(service.findByIdInScopeOrThrow('uB', adminA)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.findByIdInScopeOrThrow('uB', platform)).resolves.toMatchObject({
      id: 'uB',
    });
  });

  it('findUserIdsInScope is null for the platform and the tenant members otherwise', async () => {
    await expect(service.findUserIdsInScope(platform)).resolves.toBeNull();
    await expect(service.findUserIdsInScope(adminA)).resolves.toEqual(['uA', 'uOwner']);
  });

  it('login context = membership tenant, branch null for ALL_BRANCHES', async () => {
    await expect(service.getPrimaryBranchContext('uOwner')).resolves.toEqual({
      tenantId: 'tA',
      branchId: null,
    });
    await expect(service.getPrimaryBranchContext('uNone')).resolves.toBeNull();
  });
});
