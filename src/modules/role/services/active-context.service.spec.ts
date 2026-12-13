import { BranchAccessType } from '../../user/enums/branch-access-type.enum';
import { TenantUserStatus } from '../../user/enums/tenant-user-status.enum';
import { RoleScope } from '../enums/role-scope.enum';
import type { EffectiveGrantRow } from '../repositories/user-role.repository';
import { ActiveContextService, jwtPermissions, jwtRoles } from './active-context.service';

const branch = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  tenantId: 't1',
  name: `Cabang ${id}`,
  code: id.toUpperCase(),
  status: 'active',
  deletedAt: null,
  ...over,
});
const tenant = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  name: 'Apotek Sehat',
  code: 'APT-001',
  status: 'active',
  deletedAt: null,
  ...over,
});
const member = (type: BranchAccessType, status = TenantUserStatus.Active) => ({
  userId: 'u1',
  tenantId: 't1',
  branchAccessType: type,
  status,
});
const g = (
  roleCode: string,
  permissionCode: string | null,
  roleScope = RoleScope.Tenant,
): EffectiveGrantRow => ({
  roleId: `r-${roleCode}`,
  roleCode,
  roleName: roleCode,
  roleScope,
  permissionCode,
});

function setup(opts: {
  membership?: ReturnType<typeof member> | null;
  scopeRows?: Array<{ branchId: string; tenantId: string }>;
  tenantBranches?: Array<ReturnType<typeof branch>>;
  branchesById?: Array<ReturnType<typeof branch>>;
  tenants?: Array<ReturnType<typeof tenant>>;
  grants?: EffectiveGrantRow[];
  stored?: string | null;
}) {
  const findGrants = jest.fn().mockResolvedValue(opts.grants ?? []);
  const findStored = jest.fn().mockResolvedValue(opts.stored ?? null);
  const service = new ActiveContextService(
    { findByUser: jest.fn().mockResolvedValue(opts.membership ?? null) } as never,
    { findByUser: jest.fn().mockResolvedValue(opts.scopeRows ?? []) } as never,
    {
      findByTenant: jest.fn().mockResolvedValue(opts.tenantBranches ?? []),
      findByIdsWithDeleted: jest.fn().mockResolvedValue(opts.branchesById ?? []),
    } as never,
    { findByIdsWithDeleted: jest.fn().mockResolvedValue(opts.tenants ?? [tenant()]) } as never,
    { findEffectiveGrants: findGrants } as never,
    { findActiveBranchId: findStored } as never,
  );
  return { service, findGrants, findStored };
}

describe('ActiveContextService (Dynamic RBAC BR-BR-02, BR-AB-02..04, BR-RT-01)', () => {
  it('SINGLE: the only effective branch is active automatically (BR-AB-02)', async () => {
    const { service, findGrants } = setup({
      membership: member(BranchAccessType.Single),
      scopeRows: [{ branchId: 'smt', tenantId: 't1' }],
      branchesById: [branch('smt')],
      grants: [g('KASIR', 'billing.sale.create'), g('KASIR', 'inventory.pos_item.read')],
    });
    const ctx = await service.resolve('u1', 's1');

    expect(findGrants).toHaveBeenCalledWith('u1', 't1');
    expect(ctx.context).toMatchObject({
      tenantId: 't1',
      branchId: 'smt',
      branchAccessType: BranchAccessType.Single,
      needsBranchSelection: false,
      status: 'active',
    });
    expect(ctx.role).toEqual({ id: 'r-KASIR', code: 'KASIR', name: 'KASIR' });
    expect(ctx.permissions).toEqual(['billing.sale.create', 'inventory.pos_item.read']);
  });

  it('ALL: every active branch of the tenant, sorted by code; none chosen -> selection needed', async () => {
    const { service } = setup({
      membership: member(BranchAccessType.All),
      tenantBranches: [branch('smt'), branch('jda'), branch('off', { status: 'inactive' })],
    });
    const ctx = await service.resolve('u1', 's1');

    expect(ctx.effectiveBranches.map((b) => b.id)).toEqual(['jda', 'smt']);
    expect(ctx.context).toMatchObject({
      branchId: null,
      needsBranchSelection: true,
      status: 'active',
    });
  });

  it('uses the stored choice of the session while it is still effective (BR-AB-01/04)', async () => {
    const opts = {
      membership: member(BranchAccessType.Multiple),
      scopeRows: [
        { branchId: 'smt', tenantId: 't1' },
        { branchId: 'jda', tenantId: 't1' },
      ],
      branchesById: [branch('smt'), branch('jda')],
    };
    const chosen = await setup({ ...opts, stored: 'jda' }).service.resolve('u1', 's1');
    expect(chosen.context?.activeBranch).toEqual({ id: 'jda', code: 'JDA', name: 'Cabang jda' });
    expect(chosen.branches.find((b) => b.isPrimary)?.branchId).toBe('jda');

    const revoked = await setup({ ...opts, stored: 'gone' }).service.resolve('u1', 's1');
    expect(revoked.context).toMatchObject({ branchId: null, needsBranchSelection: true });
  });

  it('AC-AB-04: stored branch removed from scope or deactivated -> never active; one left = automatic', async () => {
    // JDA dicabut dari scope: sisa SMT -> otomatis SMT, bukan JDA
    const dropped = await setup({
      membership: member(BranchAccessType.Multiple),
      scopeRows: [{ branchId: 'smt', tenantId: 't1' }],
      branchesById: [branch('smt')],
      stored: 'jda',
    }).service.resolve('u1', 's1');
    expect(dropped.context).toMatchObject({ branchId: 'smt', needsBranchSelection: false });

    // ALL: JDA dinonaktifkan -> tidak ada di cabang efektif, sisa SMT otomatis
    const inactive = await setup({
      membership: member(BranchAccessType.All),
      tenantBranches: [branch('smt'), branch('jda', { status: 'inactive' })],
      stored: 'jda',
    }).service.resolve('u1', 's1');
    expect(inactive.context).toMatchObject({ branchId: 'smt', needsBranchSelection: false });

    // Cabang di scope MULTIPLE terhapus/nonaktif sehingga sisa dua cabang lain -> wajib pilih ulang
    const several = await setup({
      membership: member(BranchAccessType.All),
      tenantBranches: [branch('smt'), branch('bdg'), branch('jda', { deletedAt: new Date() })],
      stored: 'jda',
    }).service.resolve('u1', 's1');
    expect(several.context).toMatchObject({ branchId: null, needsBranchSelection: true });
  });

  it('no session id = no stored lookup (right after login)', async () => {
    const { service, findStored } = setup({
      membership: member(BranchAccessType.All),
      tenantBranches: [],
    });
    await service.resolve('u1');
    expect(findStored).not.toHaveBeenCalled();
  });

  it('flags an inactive tenant and a member without usable branches', async () => {
    const inactiveTenant = await setup({
      membership: member(BranchAccessType.All),
      tenantBranches: [branch('smt')],
      tenants: [tenant({ status: 'inactive' })],
    }).service.resolve('u1');
    expect(inactiveTenant.context?.status).toBe('tenant_inactive');

    const noBranch = await setup({
      membership: member(BranchAccessType.All),
      tenantBranches: [],
    }).service.resolve('u1');
    expect(noBranch.context?.status).toBe('branch_inactive');
  });

  it('inactive membership = no context and no tenant grants (BR-BR-08); platform roles kept', async () => {
    const { service, findGrants } = setup({
      membership: member(BranchAccessType.All, TenantUserStatus.Inactive),
      grants: [g('SUPER_ADMIN', 'identity.tenant.create', RoleScope.Platform)],
    });
    const ctx = await service.resolve('u1');

    expect(findGrants).toHaveBeenCalledWith('u1', null);
    expect(ctx.context).toBeNull();
    expect(ctx.role).toBeNull();
    expect(ctx.platformRoles).toEqual(['SUPER_ADMIN']);
  });

  it('ignores scope rows of another tenant', async () => {
    const { service } = setup({
      membership: member(BranchAccessType.Single),
      scopeRows: [{ branchId: 'x', tenantId: 't2' }],
      branchesById: [],
    });
    const ctx = await service.resolve('u1');
    expect(ctx.effectiveBranches).toEqual([]);
  });
});

describe('jwtRoles / jwtPermissions', () => {
  const ctx = {
    context: null,
    roles: ['OWNER', 'SUPER_ADMIN'],
    platformRoles: ['SUPER_ADMIN'],
    permissions: ['billing.sale.create', 'identity.user.read', 'inventory.item.read'],
    role: null,
    effectiveBranches: [],
    branches: [],
  };

  it('drops platform roles and filters permissions per service prefix', () => {
    expect(jwtRoles(ctx)).toEqual(['OWNER']);
    expect(jwtPermissions(ctx, 'inventory')).toEqual(['inventory.item.read']);
    expect(jwtPermissions(ctx, 'identity')).toEqual(['identity.user.read']);
  });
});
