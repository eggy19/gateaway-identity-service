import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { MenuAudience } from '../enums/menu-audience.enum';
import { PlatformMenuService } from './platform-menu.service';

const ciso: ActorScope = {
  userId: 'ciso',
  tenantId: null,
  isPlatform: true,
  roles: ['SUPER_ADMIN'],
  permissions: [],
};
const menu = (id: string, parentId: string | null, over: Record<string, unknown> = {}) => ({
  id,
  parentId,
  code: id,
  name: id,
  audience: MenuAudience.Tenant,
  routePath: null as string | null,
  icon: null,
  sortOrder: 0,
  isActive: true,
  ...over,
});

describe('PlatformMenuService (BR-MN-01..05)', () => {
  const menus = [
    menu('inventory', null),
    menu('master', 'inventory'),
    menu('item', 'master', { routePath: '/item' }),
    menu('platform', null, { audience: MenuAudience.Platform }),
  ];
  let menuRepository: Record<string, jest.Mock>;
  let permissionRepository: Record<string, jest.Mock>;
  let audit: { record: jest.Mock };
  let service: PlatformMenuService;

  beforeEach(() => {
    menuRepository = {
      findAll: jest.fn().mockResolvedValue(menus),
      findById: jest.fn((id: string) => Promise.resolve(menus.find((m) => m.id === id) ?? null)),
      existsByCode: jest.fn().mockResolvedValue(false),
      countChildren: jest.fn().mockResolvedValue(0),
      create: jest.fn((d: object) => ({ id: 'new', ...d })),
      save: jest.fn((e: object) => Promise.resolve(e)),
      softDelete: jest.fn(),
    };
    permissionRepository = {
      findAll: jest.fn().mockResolvedValue([]),
      countByMenu: jest.fn().mockResolvedValue(0),
    };
    audit = { record: jest.fn() };
    service = new PlatformMenuService(
      menuRepository as never,
      permissionRepository as never,
      audit as never,
      { transaction: jest.fn((cb: (m: unknown) => unknown) => cb({ tx: true })) } as never,
    );
  });

  const create = (over: Record<string, unknown>) =>
    service.create({ code: 'x_menu', name: 'X', audience: MenuAudience.Tenant, ...over }, ciso);

  it('creates a child of a group menu and audits it (tenant_id NULL)', async () => {
    await expect(create({ parentId: 'master', routePath: '/x' })).resolves.toMatchObject({
      parentId: 'master',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: null, action: 'MENU_CREATED', entityType: 'MENU' }),
      { tx: true },
    );
  });

  it('AC-MN-01: level 4 or a child of a page -> 422', async () => {
    menus.push(menu('level3', 'master'));
    await expect(create({ parentId: 'level3' })).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    menus.pop();
    await expect(create({ parentId: 'item' })).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('BR-MN-03: audience must match the parent', async () => {
    await expect(create({ parentId: 'platform' })).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('BR-MN-04: duplicate code -> 409', async () => {
    menuRepository.existsByCode.mockResolvedValue(true);
    await expect(create({})).rejects.toBeInstanceOf(ConflictException);
  });

  it('update: a page cannot have sub-menus and a group cannot have permissions (BR-MN-02)', async () => {
    await expect(
      service.update('master', { name: 'M', parentId: 'inventory', routePath: '/m' }, ciso),
    ).resolves.toBeDefined();
    menuRepository.countChildren.mockResolvedValue(1);
    await expect(
      service.update('master', { name: 'M', parentId: 'inventory', routePath: '/m' }, ciso),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    permissionRepository.countByMenu.mockResolvedValue(1);
    await expect(
      service.update('item', { name: 'I', parentId: 'master', routePath: null }, ciso),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('update: moving a menu under its own descendant -> 422', async () => {
    await expect(
      service.update('inventory', { name: 'Inv', parentId: 'master' }, ciso),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('BR-MN-05: delete is blocked while sub-menus or permissions exist', async () => {
    menuRepository.countChildren.mockResolvedValue(1);
    await expect(service.remove('master', ciso)).rejects.toBeInstanceOf(ConflictException);
    menuRepository.countChildren.mockResolvedValue(0);
    await service.remove('master', ciso);
    expect(menuRepository.softDelete).toHaveBeenCalledWith('master', 'ciso', { tx: true });
  });
});
