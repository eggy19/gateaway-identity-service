import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { MenuAudience } from '../enums/menu-audience.enum';
import { PlatformPermissionService } from './platform-permission.service';

describe('PlatformPermissionService (BR-PM-01..04, AC-MN-02/03)', () => {
  const ciso: ActorScope = {
    userId: 'ciso',
    tenantId: null,
    isPlatform: true,
    roles: ['SUPER_ADMIN'],
    permissions: [],
  };
  const menus: Record<string, object> = {
    page: { id: 'page', routePath: '/item', audience: MenuAudience.Tenant },
    group: { id: 'group', routePath: null, audience: MenuAudience.Tenant },
    platformPage: { id: 'platformPage', routePath: '/p/tenant', audience: MenuAudience.Platform },
  };
  const existing = {
    id: 'p1',
    code: 'inventory.item.read',
    menuId: 'page',
    isPlatform: false,
    sortOrder: 1,
  };

  let permissionRepository: Record<string, jest.Mock>;
  let audit: { record: jest.Mock };
  let service: PlatformPermissionService;

  beforeEach(() => {
    permissionRepository = {
      existsByCode: jest.fn().mockResolvedValue(false),
      findById: jest.fn().mockResolvedValue({ ...existing }),
      create: jest.fn((d: object) => ({ id: 'new', ...d })),
      save: jest.fn((e: object) => Promise.resolve(e)),
    };
    audit = { record: jest.fn() };
    service = new PlatformPermissionService(
      permissionRepository as never,
      { findByIdOrThrow: jest.fn((id: string) => Promise.resolve(menus[id])) } as never,
      audit as never,
      { transaction: jest.fn((cb: (m: unknown) => unknown) => cb({ tx: true })) } as never,
    );
  });

  const create = (menuId: string) =>
    service.create({ code: 'inventory.item.export', name: 'Ekspor', menuId } as never, ciso);

  it('creates under a page menu; isPlatform follows the menu audience (BR-MN-03)', async () => {
    await expect(create('page')).resolves.toMatchObject({
      service: 'inventory',
      resource: 'item',
      action: 'export',
      isPlatform: false,
      isActive: true,
    });
    await expect(create('platformPage')).resolves.toMatchObject({ isPlatform: true });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PERMISSION_CREATED', tenantId: null }),
      { tx: true },
    );
  });

  it('AC-MN-02: a group menu cannot hold permissions -> 422', async () => {
    await expect(create('group')).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('AC-MN-03: duplicate code -> 409; update never touches the code', async () => {
    permissionRepository.existsByCode.mockResolvedValue(true);
    await expect(create('page')).rejects.toBeInstanceOf(ConflictException);

    const saved = await service.update(
      'p1',
      { name: 'Lihat item', menuId: 'page', code: 'hacked.code.x' } as never,
      ciso,
    );
    expect(saved.code).toBe('inventory.item.read');
  });

  it('a permission cannot move between tenant and platform menus -> 422', async () => {
    await expect(
      service.update('p1', { name: 'x', menuId: 'platformPage' } as never, ciso),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('BR-PM-03: deactivation keeps the row and is audited', async () => {
    await expect(service.setActive('p1', { isActive: false }, ciso)).resolves.toMatchObject({
      isActive: false,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PERMISSION_DEACTIVATED' }),
      { tx: true },
    );
  });
});
