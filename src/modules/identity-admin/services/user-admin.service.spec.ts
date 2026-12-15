import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { AccessPolicyService } from '../../role/services/access-policy.service';
import { UserStatus } from '../../user/enums/user-status.enum';
import { TenantUserRepository } from '../../user/repositories/tenant-user.repository';
import { UserSecurityService } from '../../user/services/user-security.service';
import { UserService } from '../../user/services/user.service';
import { UserAdminService } from './user-admin.service';

describe('UserAdminService (Dynamic RBAC BR-RL-06/08)', () => {
  const manager = { tx: true };
  const adminA: ActorScope = {
    userId: 'adm',
    tenantId: 'tA',
    isPlatform: false,
    roles: ['ADMIN'],
    permissions: [],
  };
  const inactive = { status: UserStatus.Inactive };
  const active = { status: UserStatus.Active };

  let userService: {
    findByIdInScopeOrThrow: jest.Mock;
    findByIdOrThrow: jest.Mock;
    updateStatus: jest.Mock;
    findDetail: jest.Mock;
    updateProfile: jest.Mock;
  };
  let userSecurityService: { unlock: jest.Mock };
  let tenantUserRepository: { findByUser: jest.Mock };
  let policy: {
    assertCanManageUser: jest.Mock;
    lockTenant: jest.Mock;
    assertAccessManagerRemains: jest.Mock;
  };
  let service: UserAdminService;

  beforeEach(() => {
    userService = {
      findByIdInScopeOrThrow: jest.fn().mockResolvedValue({ id: 'target' }),
      findByIdOrThrow: jest.fn().mockResolvedValue({ id: 'target', status: UserStatus.Active }),
      updateStatus: jest.fn().mockResolvedValue({ id: 'target' }),
      findDetail: jest.fn().mockResolvedValue({ detail: true }),
      updateProfile: jest.fn().mockResolvedValue({ id: 'target' }),
    };
    userSecurityService = { unlock: jest.fn() };
    tenantUserRepository = { findByUser: jest.fn().mockResolvedValue({ tenantId: 'tA' }) };
    policy = {
      assertCanManageUser: jest.fn(),
      lockTenant: jest.fn(),
      assertAccessManagerRemains: jest.fn(),
    };
    service = new UserAdminService(
      userService as unknown as UserService,
      userSecurityService as unknown as UserSecurityService,
      tenantUserRepository as unknown as TenantUserRepository,
      policy as unknown as AccessPolicyService,
      {
        transaction: jest.fn((cb: (m: unknown) => unknown) => cb(manager)),
      } as unknown as DataSource,
    );
  });

  it('404s for a user outside the actor tenant before anything else', async () => {
    userService.findByIdInScopeOrThrow.mockRejectedValue(new NotFoundException());
    await expect(service.updateStatus('other', inactive, adminA)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(userService.updateStatus).not.toHaveBeenCalled();
  });

  it('refuses to deactivate oneself (422)', async () => {
    await expect(service.updateStatus('adm', inactive, adminA)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('403 when the actor may not manage the target (anti-escalation)', async () => {
    policy.assertCanManageUser.mockRejectedValue(new ForbiddenException());
    await expect(service.updateStatus('target', inactive, adminA)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(userService.updateStatus).not.toHaveBeenCalled();
  });

  it('deactivates inside a tenant-locked transaction and checks an access manager remains', async () => {
    await service.updateStatus('target', inactive, adminA);
    expect(policy.lockTenant).toHaveBeenCalledWith('tA', manager);
    expect(userService.updateStatus).toHaveBeenCalledWith('target', inactive, manager);
    expect(policy.assertAccessManagerRemains).toHaveBeenCalledWith('tA', manager);
  });

  it('409 rolls back when the last access manager would be deactivated', async () => {
    policy.assertAccessManagerRemains.mockRejectedValue(new ConflictException());
    await expect(service.updateStatus('target', inactive, adminA)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('activation needs no transaction', async () => {
    await service.updateStatus('target', active, adminA);
    expect(policy.lockTenant).not.toHaveBeenCalled();
    expect(userService.updateStatus).toHaveBeenCalledWith('target', active);
  });

  it('updateProfile checks the target for others (403) but not for oneself', async () => {
    policy.assertCanManageUser.mockRejectedValue(new ForbiddenException());
    await expect(service.updateProfile('target', { name: 'x' }, adminA)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(userService.updateProfile).not.toHaveBeenCalled();
    await expect(service.updateProfile('adm', { name: 'x' }, adminA)).resolves.toBeDefined();
  });

  it('BR-BR-10: list passes the viewable ids; detail is 404 outside the branch range', async () => {
    const findAllWithContext = jest.fn().mockResolvedValue(['row']);
    Object.assign(userService, { findAllWithContext });
    Object.assign(policy, {
      findViewableUserIds: jest.fn().mockResolvedValue(['adm', 'jda']),
      assertCanView: jest.fn().mockRejectedValueOnce(new NotFoundException()),
    });
    await expect(service.list(adminA)).resolves.toEqual(['row']);
    expect(findAllWithContext).toHaveBeenCalledWith(adminA, ['adm', 'jda']);

    await expect(service.detail('owner', adminA)).rejects.toBeInstanceOf(NotFoundException);
    expect(userService.findDetail).not.toHaveBeenCalled();
    await expect(service.detail('jda', adminA)).resolves.toEqual({ detail: true });
  });

  it('unlock checks the target and returns the detail', async () => {
    await expect(service.unlock('target', adminA)).resolves.toEqual({ detail: true });
    expect(policy.assertCanManageUser).toHaveBeenCalledWith(adminA, 'target', 'tA');
    expect(userSecurityService.unlock).toHaveBeenCalledWith('target', 'adm');
  });
});
