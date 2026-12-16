/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return --
   raw SQL rows and stub request/session objects are untyped by nature in this DB test. */
// Better Auth ships ESM only; login/sign-up are out of scope (users and sessions are inserted directly).
jest.mock('better-auth', () => ({ betterAuth: () => ({ api: {}, handler: jest.fn() }) }));

import { HttpService } from '@nestjs/axios';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { decodeJwt } from 'jose';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { AUTH_INSTANCE } from '../../src/shared/auth/auth.tokens';
import { MenuAudience } from '../../src/modules/role/enums/menu-audience.enum';
import { PlatformMenuService } from '../../src/modules/role/services/platform-menu.service';
import { AuditLogController } from '../../src/modules/audit/controllers/audit-log.controller';
import { AuditService } from '../../src/modules/audit/services/audit.service';
import { AuthController } from '../../src/modules/auth/controllers/auth.controller';
import { AdminSessionService } from '../../src/modules/auth/services/admin-session.service';
import { LoginHistoryService } from '../../src/modules/auth/services/login-history.service';
import { GatewayService } from '../../src/modules/gateway/gateway.service';
import { UserAdminService } from '../../src/modules/identity-admin/services/user-admin.service';
import { UserAccessService } from '../../src/modules/identity-admin/services/user-access.service';
import { RoleStatus } from '../../src/modules/role/enums/role-status.enum';
import { ActiveContextService } from '../../src/modules/role/services/active-context.service';
import { PlatformPermissionService } from '../../src/modules/role/services/platform-permission.service';
import { RoleService } from '../../src/modules/role/services/role.service';
import { RoleTemplateService } from '../../src/modules/role/services/role-template.service';
import { TenantController } from '../../src/modules/tenant/controllers/tenant.controller';
import { TenantUserStatus } from '../../src/modules/user/enums/tenant-user-status.enum';
import { BranchAccessType } from '../../src/modules/user/enums/branch-access-type.enum';
import { ActorScope, buildActorScope } from '../../src/shared/auth/actor-scope';

/**
 * Dynamic RBAC & Hybrid Branch Access (spec dokumentasi/portal/dynamic-rbac-spec-gateway.md §9)
 * against the real app wiring + PostgreSQL migrated to 1750000000007. Run on a scratch database:
 *   DB_DATABASE=<scratch> npm run test:db -- dynamic-rbac
 * Test data is created under random codes and removed in afterAll.
 */
describe('Dynamic RBAC - real app + PostgreSQL', () => {
  const PLATFORM_USER = 'cccccccc-0000-0000-0000-000000000001'; // SeedFixedIds: SUPER_ADMIN
  const tag = randomUUID().slice(0, 6);
  const requestMock = jest.fn();

  let app: INestApplication;
  let ds: DataSource;
  let contexts: ActiveContextService;
  let gateway: GatewayService;
  let auth: AuthController;
  let roles: RoleService;
  let access: UserAccessService;

  const tenantIds: string[] = [];
  const platformIds: string[] = []; // menus + permissions created by the CISO flow
  const userIds: string[] = [];
  let tenant: string;
  let tenantB: string;
  let smt: string;
  let jda: string;
  let off: string;
  let branchB: string;
  let owner: string;
  let kasir: string;
  const role: Record<string, string> = {};

  const q = <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => ds.query(sql, params);
  const actor = async (userId: string): Promise<ActorScope> =>
    buildActorScope(userId, await contexts.resolve(userId));

  async function mkBranch(tenantId: string, code: string, status = 'active'): Promise<string> {
    const [row] = await q(
      `insert into branch (tenant_id, name, code, status) values ($1, $2, $3, $4) returning id`,
      [tenantId, `Cabang ${code}`, code, status],
    );
    return row.id;
  }
  async function mkMember(
    name: string,
    tenantId: string,
    roleId: string,
    type: BranchAccessType,
    branches: string[],
  ): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into "user" (id, name, email, "emailVerified", status) values ($1, $2, $3, true, 'active')`,
      [id, name, `drbac-${tag}-${userIds.length}@test.invalid`],
    );
    userIds.push(id);
    await q(
      `insert into tenant_user (tenant_id, user_id, branch_access_type) values ($1, $2, $3)`,
      [tenantId, id, type],
    );
    for (const branchId of branches) {
      await q(`insert into user_branch (user_id, branch_id, tenant_id) values ($1, $2, $3)`, [
        id,
        branchId,
        tenantId,
      ]);
    }
    await q(`insert into user_role (user_id, role_id, tenant_id) values ($1, $2, $3)`, [
      id,
      roleId,
      tenantId,
    ]);
    return id;
  }
  async function mkSession(userId: string): Promise<string> {
    const [row] = await q(
      `insert into "session" ("expiresAt", token, "updatedAt", "userId")
       values (now() + interval '1 day', $1, now(), $2) returning id`,
      [randomUUID(), userId],
    );
    return row.id;
  }
  async function forward(userId: string, sessionId: string) {
    requestMock.mockClear();
    await gateway.forward(
      {
        method: 'GET',
        originalUrl: '/api/v1/inventory/master/items',
        url: '/api/v1/inventory/master/items',
        headers: {},
        requestId: 'req-drbac',
      } as any,
      { id: userId, name: 'x' } as any,
      { id: sessionId } as any,
      'inventory',
    );
    const token: string = requestMock.mock.calls[0][0].headers['x-user-context'];
    return decodeJwt(token) as { branchId: string; roles: string[]; permissions: string[] };
  }
  const switchBranch = (userId: string, sessionId: string, branchId: string) =>
    auth.switchActiveBranch(
      { branchId },
      { id: userId } as any,
      { id: sessionId } as any,
      {} as any,
    );

  beforeAll(async () => {
    for (const k of ['INVENTORY', 'BILLING', 'CLINICAL', 'NOTIFICATION']) {
      process.env[`${k}_SERVICE_URL`] ??= 'http://127.0.0.1:1';
    }
    requestMock.mockResolvedValue({ status: 200, data: { ok: true } });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(HttpService)
      .useValue({ axiosRef: { request: requestMock } })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    ds = app.get<DataSource>(getDataSourceToken());
    contexts = app.get(ActiveContextService);
    gateway = app.get(GatewayService);
    auth = app.get(AuthController);
    roles = app.get(RoleService);
    access = app.get(UserAccessService);

    // AC-RL-01: creating a tenant copies the active templates in the same transaction.
    const tenantCtl = app.get(TenantController);
    tenant = (
      await tenantCtl.create({ name: `DRBAC ${tag}`, code: `DRBAC-${tag}` }, {
        id: PLATFORM_USER,
      } as any)
    ).id;
    tenantB = (
      await tenantCtl.create({ name: `DRBAC B ${tag}`, code: `DRBACB-${tag}` }, {
        id: PLATFORM_USER,
      } as any)
    ).id;
    tenantIds.push(tenant, tenantB);
    for (const r of await q(`select id, code from role where tenant_id = $1`, [tenant]))
      role[r.code] = r.id;
    [smt] = (await q(`select id from branch where tenant_id = $1`, [tenant])).map((r) => r.id);
    jda = await mkBranch(tenant, 'JDA');
    off = await mkBranch(tenant, 'OFF', 'inactive');
    [branchB] = (await q(`select id from branch where tenant_id = $1`, [tenantB])).map((r) => r.id);

    owner = await mkMember('Owner', tenant, role.OWNER, BranchAccessType.All, []);
    kasir = await mkMember('Kasir', tenant, role.KASIR, BranchAccessType.Single, [smt]);
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    try {
      await q(`delete from tenant_audit_log where tenant_id = any($1::uuid[])`, [tenantIds]);
      await q(
        `delete from tenant_audit_log where tenant_id is null and entity_id = any($1::uuid[])`,
        [platformIds],
      );
      await q(`delete from role_permission where permission_id = any($1::uuid[])`, [platformIds]);
      await q(`delete from permission where id = any($1::uuid[])`, [platformIds]);
      await q(`delete from platform_menu where id = any($1::uuid[]) and parent_id is not null`, [
        platformIds,
      ]);
      await q(`delete from platform_menu where id = any($1::uuid[])`, [platformIds]);
      await q(`delete from login_history where tenant_id = any($1::uuid[])`, [tenantIds]);
      await q(`delete from user_security where user_id = any($1::uuid[])`, [userIds]);
      await q(`delete from "session" where "userId" = any($1::uuid[])`, [userIds]);
      await q(`delete from user_role where user_id = any($1::uuid[])`, [userIds]);
      await q(`delete from user_branch where user_id = any($1::uuid[])`, [userIds]);
      await q(`delete from tenant_user where user_id = any($1::uuid[])`, [userIds]);
      await q(`delete from "user" where id = any($1::uuid[])`, [userIds]);
      await q(
        `delete from role_permission where role_id in (select id from role where tenant_id = any($1::uuid[]))`,
        [tenantIds],
      );
      await q(`delete from role where tenant_id = any($1::uuid[])`, [tenantIds]);
      await q(`delete from branch where tenant_id = any($1::uuid[])`, [tenantIds]);
      await q(`delete from tenant where id = any($1::uuid[])`, [tenantIds]);
    } finally {
      await app.close();
    }
  });

  it('AC-RL-01: the new tenant owns copies of the 4 templates with the same permissions', async () => {
    expect(Object.keys(role).sort()).toEqual(['ADMIN', 'APOTEKER', 'KASIR', 'OWNER']);
    const [diff] = await q(
      `select count(*)::int as n from role t
       join role r on r.code = t.code and r.tenant_id = $1
       where t.scope = 'TEMPLATE' and t.deleted_at is null
         and (select array_agg(permission_id order by permission_id) from role_permission where role_id = t.id and deleted_at is null)
          <> (select array_agg(permission_id order by permission_id) from role_permission where role_id = r.id and deleted_at is null)`,
      [tenant],
    );
    expect(diff.n).toBe(0);
  });

  it('AC-AB-01: a SINGLE member works right away; JWT claims keep their shape (AC-CP-01)', async () => {
    const claims = await forward(kasir, await mkSession(kasir));
    expect(claims.branchId).toBe(smt);
    expect(claims.roles).toEqual(['KASIR']);
    expect(claims.permissions.every((p) => p.startsWith('inventory.'))).toBe(true);
    expect(claims.permissions).toContain('inventory.pos_item.read');
  });

  it('AC-AB-02/03: ALL member must choose; each session keeps its own branch', async () => {
    const s1 = await mkSession(owner);
    const s2 = await mkSession(owner);
    const me = await auth.me({ id: owner } as any, { id: s1 } as any);
    expect(me.context).toMatchObject({
      branchAccessType: 'ALL_BRANCHES',
      needsBranchSelection: true,
    });
    expect(me.effectiveBranches.map((b) => b.id).sort()).toEqual([smt, jda].sort());
    expect(me.role?.code).toBe('OWNER');
    expect(me.menus.map((m) => m.code)).toEqual(
      expect.arrayContaining(['inventory', 'administration']),
    );
    await expect(forward(owner, s1)).rejects.toMatchObject({
      status: 409,
      name: 'ACTIVE_BRANCH_REQUIRED',
    });

    await switchBranch(owner, s1, smt);
    await switchBranch(owner, s2, jda);
    expect((await forward(owner, s1)).branchId).toBe(smt);
    expect((await forward(owner, s2)).branchId).toBe(jda);

    const [log] = await q(
      `select action from tenant_audit_log where tenant_id = $1 and entity_id = $2`,
      [tenant, s2],
    );
    expect(log.action).toBe('ACTIVE_BRANCH_SWITCHED');
  });

  it('AC-AB-05: switch -> other tenant 404, outside scope 403, inactive 422', async () => {
    const s = await mkSession(kasir);
    await expect(switchBranch(kasir, s, branchB)).rejects.toMatchObject({ status: 404 });
    await expect(switchBranch(kasir, s, jda)).rejects.toMatchObject({ status: 403 });
    await expect(switchBranch(owner, await mkSession(owner), off)).rejects.toMatchObject({
      status: 422,
    });
  });

  it('AC-BR-03: a new branch joins every ALL member automatically', async () => {
    const extra = await mkBranch(tenant, 'NEW');
    const ctx = await contexts.resolve(owner);
    expect(ctx.effectiveBranches.map((b) => b.id)).toContain(extra);
    await q(`update branch set status = 'inactive' where id = $1`, [extra]);
  });

  it('AC-RL-02 / AC-BR-05: a custom role applies on the next request without logout, and is audited', async () => {
    const ownerActor = await actor(owner);
    const [stockRead] = await q(`select id from permission where code = 'inventory.stock.read'`);
    const [grCreate] = await q(
      `select id from permission where code = 'inventory.goods_receipt.create'`,
    );
    const gudang = await roles.create(
      { name: 'Gudang', permissionIds: [stockRead.id, grCreate.id] },
      ownerActor,
    );
    expect(gudang.role.code).toBe('GUDANG');

    const s = await mkSession(kasir);
    await access.updateAccess(
      kasir,
      {
        roleId: gudang.role.id,
        branchAccessType: BranchAccessType.Multiple,
        branchIds: [smt, jda],
      },
      ownerActor,
    );
    await switchBranch(kasir, s, jda);
    const claims = await forward(kasir, s);
    expect(claims.roles).toEqual(['GUDANG']);
    expect(claims.permissions).toEqual(['inventory.goods_receipt.create', 'inventory.stock.read']);

    const [log] = await q(
      `select before, after from tenant_audit_log where action = 'USER_ACCESS_CHANGED' and entity_id = $1`,
      [kasir],
    );
    expect(log.before.roleCode).toBe('KASIR');
    expect(log.after).toMatchObject({ roleCode: 'GUDANG', branchAccessType: 'MULTIPLE_BRANCH' });
  });

  it('AC-MN-04: a deactivated permission drops out at once; re-activation restores it', async () => {
    const ciso = await actor(PLATFORM_USER);
    const permissions = app.get(PlatformPermissionService);
    const [perm] = await q(
      `select id from permission where code = 'inventory.goods_receipt.create'`,
    );
    try {
      await permissions.setActive(perm.id, { isActive: false }, ciso);
      const ctx = await contexts.resolve(kasir);
      expect(ctx.permissions).toEqual(['inventory.stock.read']);
      // The tenant saves the role from a matrix that only lists active permissions (BR-PM-03).
      const [stockRead] = await q(`select id from permission where code = 'inventory.stock.read'`);
      await roles.update(
        ctx.role!.id,
        { name: 'Gudang', permissionIds: [stockRead.id] },
        await actor(owner),
      );
    } finally {
      await permissions.setActive(perm.id, { isActive: true }, ciso);
    }
    expect((await contexts.resolve(kasir)).permissions).toContain('inventory.goods_receipt.create');
  });

  it('AC-MN-04b: saving a role while a menu is inactive keeps the grants under that menu', async () => {
    const ciso = await actor(PLATFORM_USER);
    const menus = app.get(PlatformMenuService);
    const [perm] = await q(
      `select id, menu_id from permission where code = 'inventory.goods_receipt.create'`,
    );
    const [stockRead] = await q(`select id from permission where code = 'inventory.stock.read'`);
    const roleId = (await contexts.resolve(kasir)).role!.id;
    try {
      await menus.setActive(perm.menu_id, { isActive: false }, ciso);
      // The matrix (GET /permissions) hides the whole menu, so the client only sends stock.read.
      await roles.update(
        roleId,
        { name: 'Gudang', permissionIds: [stockRead.id] },
        await actor(owner),
      );
    } finally {
      await menus.setActive(perm.menu_id, { isActive: true }, ciso);
    }
    const kept = await q(
      `select 1 from role_permission where role_id = $1 and permission_id = $2 and deleted_at is null`,
      [roleId, perm.id],
    );
    expect(kept).toHaveLength(1);
  });

  it('AC-RL-03b: a template-copied role holding a retired permission can be saved from its own detail', async () => {
    const ownerActor = await actor(owner);
    const [retired] = await q(`select id from permission where code = 'identity.user_role.revoke'`);
    const [audit] = await q(`select id from permission where code = 'identity.audit_log.read'`);
    const [extra] = await q(`select id from permission where code = 'inventory.stock.read'`);
    await q(
      `insert into role_permission (role_id, permission_id) select $1, p from unnest($2::uuid[]) p
       where not exists (select 1 from role_permission x where x.role_id = $1 and x.permission_id = p and x.deleted_at is null)`,
      [role.ADMIN, [retired.id, audit.id]],
    );

    const detail = await roles.findDetail(role.ADMIN, ownerActor);
    const ids = detail.permissions.map((p) => p.id);
    expect(ids).not.toContain(retired.id); // hidden: inactive
    expect(ids).not.toContain(audit.id); // hidden: its menu (Log Audit) is inactive

    await roles.update(
      role.ADMIN,
      { name: detail.role.name, permissionIds: [...new Set([...ids, extra.id])] },
      ownerActor,
    );
    const kept = await q(
      `select 1 from role_permission where role_id = $1 and permission_id = any($2::uuid[]) and deleted_at is null`,
      [role.ADMIN, [retired.id, audit.id]],
    );
    expect(kept).toHaveLength(2); // preserved server-side
  });

  it('BR-RL-08: assigning a role whose hidden (inactive-menu) grant the actor lacks is 403', async () => {
    const ownerActor = await actor(owner);
    const weak = {
      ...ownerActor,
      permissions: ownerActor.permissions.filter((p) => p !== 'identity.audit_log.read'),
    };
    // role.ADMIN holds identity.audit_log.read (template), hidden from GET /roles/:id by its menu.
    await expect(
      access.updateAccess(
        kasir,
        { roleId: role.ADMIN, branchAccessType: BranchAccessType.Single, branchIds: [smt] },
        weak,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('AC-RL-06: removing the last access manager is refused (409) and nothing changes', async () => {
    const ciso = await actor(PLATFORM_USER);
    await expect(
      access.updateAccess(
        owner,
        { roleId: role.KASIR, branchAccessType: BranchAccessType.Single, branchIds: [smt] },
        ciso,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect((await contexts.resolve(owner)).role?.code).toBe('OWNER');
    await expect(
      roles.setStatus(role.OWNER, { status: RoleStatus.Inactive }, ciso),
    ).rejects.toMatchObject({
      status: 409,
    });
  });

  it('AC-RL-07 / AC-RL-05: own role is untouchable; a held role cannot be deleted', async () => {
    const ownerActor = await actor(owner);
    await expect(
      roles.setStatus(role.OWNER, { status: RoleStatus.Inactive }, ownerActor),
    ).rejects.toMatchObject({
      status: 403,
    });
    await expect(roles.remove(role.OWNER, ownerActor)).rejects.toMatchObject({ status: 403 });
    // AC-RL-05: anyone else (here the CISO) still cannot delete a role held by active users.
    await expect(roles.remove(role.OWNER, await actor(PLATFORM_USER))).rejects.toMatchObject({
      status: 409,
    });
  });

  it('AC-AU-01: a failing audit insert rolls the role change back', async () => {
    const ownerActor = await actor(owner);
    const spy = jest
      .spyOn(app.get(AuditService), 'record')
      .mockRejectedValueOnce(new Error('audit down'));
    try {
      await expect(
        roles.update(role.APOTEKER, { name: 'Apoteker Baru', permissionIds: [] }, ownerActor),
      ).rejects.toThrow('audit down');
    } finally {
      spy.mockRestore();
    }
    const [row] = await q(`select name from role where id = $1`, [role.APOTEKER]);
    expect(row.name).toBe('Apoteker');
  });

  it('a template name must be unique, or copying templates into a new tenant would fail (409)', async () => {
    const templates = app.get(RoleTemplateService);
    await expect(
      templates.create(
        { code: `DUP_${tag}`, name: 'kasir', permissionIds: [] } as any,
        await actor(PLATFORM_USER),
      ),
    ).rejects.toMatchObject({ status: 409 });
    const [left] = await q(`select count(*)::int as n from role where code = $1`, [`DUP_${tag}`]);
    expect(left.n).toBe(0);
  });

  it('CISO flow (spec §4.1-4.2): tenant -> first Owner -> menu + permission -> visible to the Owner', async () => {
    const ciso = await actor(PLATFORM_USER);
    // Only Better Auth sign-up (ESM, mocked here) is stubbed; everything after it is the real code.
    const authApi = app.get<{ api: Record<string, unknown> }>(AUTH_INSTANCE).api;
    authApi.signUpEmail = async ({ body }: { body: { email: string; name: string } }) => {
      const id = randomUUID();
      await q(
        `insert into "user" (id, name, email, "emailVerified", status) values ($1, $2, $3, true, 'active')`,
        [id, body.name, body.email],
      );
      userIds.push(id);
      return { user: { id } };
    };

    const tenantC = (
      await app
        .get(TenantController)
        .create({ name: `DRBAC C ${tag}`, code: `DRBACC-${tag}` }, { id: PLATFORM_USER } as any)
    ).id;
    tenantIds.push(tenantC);
    const [ownerRole] = await q(`select id from role where tenant_id = $1 and code = 'OWNER'`, [
      tenantC,
    ]);
    const first = await access.createUser(
      {
        email: `drbac-${tag}-first@test.invalid`,
        password: 'not-used-by-the-stub',
        name: 'Owner C',
        tenantId: tenantC,
        roleId: ownerRole.id,
        branchAccessType: BranchAccessType.All,
        branchIds: [],
      },
      ciso,
    );
    const ctx = await contexts.resolve(first.id);
    expect(ctx.role?.code).toBe('OWNER');
    expect(ctx.context?.branchAccessType).toBe('ALL_BRANCHES');
    expect(ctx.effectiveBranches).toHaveLength(1); // the default branch, active automatically
    expect(ctx.context?.branchId).toBe(ctx.effectiveBranches[0].id);

    const word = tag.replace(/[0-9]/g, (d) => 'abcdefghij'[Number(d)]);
    const menus = app.get(PlatformMenuService);
    const group = await menus.create(
      { code: `grp_${word}`, name: 'Uji Grup', audience: MenuAudience.Tenant },
      ciso,
    );
    const page = await menus.create(
      {
        code: `page_${word}`,
        name: 'Uji Halaman',
        audience: MenuAudience.Tenant,
        parentId: group.id,
        routePath: `/uji-${word}`,
      },
      ciso,
    );
    const perm = await app.get(PlatformPermissionService).create(
      {
        code: `inventory.uji_${word}.read`,
        name: 'Lihat uji',
        description: 'uji',
        menuId: page.id,
      },
      ciso,
    );
    platformIds.push(group.id, page.id, perm.id);

    // The tenant Owner adds the new permission to a tenant role of its own and the menu appears.
    const ownerC = await actor(first.id);
    const detail = await roles.create({ name: 'Uji', permissionIds: [perm.id] }, ownerC);
    expect(detail.permissions.map((p) => p.code)).toEqual([`inventory.uji_${word}.read`]);
    const staff = await access.createUser(
      {
        email: `drbac-${tag}-staff@test.invalid`,
        password: 'not-used-by-the-stub',
        name: 'Staf C',
        roleId: detail.role.id,
        branchAccessType: BranchAccessType.Single,
        branchIds: [ctx.effectiveBranches[0].id],
      },
      ownerC,
    );
    const me = await auth.me({ id: staff.id } as any, { id: await mkSession(staff.id) } as any);
    expect(me.permissions).toEqual([`inventory.uji_${word}.read`]);
    const grp = me.menus.find((m) => m.code === `grp_${word}`);
    expect(grp?.children.map((m) => m.routePath)).toEqual([`/uji-${word}`]);
    expect(me.menus.map((m) => m.code)).not.toContain('platform');

    const cisoMe = await auth.me(
      { id: PLATFORM_USER } as any,
      { id: await mkSession(PLATFORM_USER) } as any,
    );
    expect(cisoMe.menus.map((m) => m.code)).toContain('platform');
  });

  it('GW-PRM-01: catalog permissions are granted to templates; APOTEKER never gets *_default (KR-02)', async () => {
    const rows = await ds.query(
      `select r."code" as role, array_agg(p."code" order by p."code") as perms
       from "role" r join "role_permission" rp on rp."role_id" = r."id" and rp."deleted_at" is null
       join "permission" p on p."id" = rp."permission_id"
       where r."scope" = 'TEMPLATE' and r."deleted_at" is null
         and p."code" in ('inventory.item_price.manage_default','inventory.item_branch.manage','inventory.margin_setting.update_default','billing.setting.read','billing.setting.update')
       group by r."code"`,
    );
    const byRole = Object.fromEntries(rows.map((r: any) => [r.role, r.perms]));
    expect(byRole.OWNER).toHaveLength(5);
    expect(byRole.ADMIN).toEqual(['billing.setting.read', 'inventory.item_branch.manage']);
    expect(byRole.APOTEKER).toEqual(['billing.setting.read', 'inventory.item_branch.manage']);
    expect(byRole.KASIR).toBeUndefined();
  });

  it('GW-V1: void/reconcile/report permissions are granted to templates only; KASIR gets none', async () => {
    const rows = await ds.query(
      `select r."code" as role, array_agg(p."code" order by p."code") as perms
       from "role" r join "role_permission" rp on rp."role_id" = r."id" and rp."deleted_at" is null
       join "permission" p on p."id" = rp."permission_id"
       where r."scope" = 'TEMPLATE' and r."deleted_at" is null
         and p."code" in ('billing.sale.void','billing.sale.reconcile','billing.report.read')
       group by r."code"`,
    );
    const byRole = Object.fromEntries(rows.map((r: any) => [r.role, r.perms]));
    expect(byRole.OWNER).toHaveLength(3);
    expect(byRole.APOTEKER).toHaveLength(3);
    expect(byRole.ADMIN).toEqual(['billing.report.read']);
    expect(byRole.KASIR).toBeUndefined();
    const [menu] = await ds.query(
      `select "route_path" from "platform_menu" where "code" = 'cashier_daily_report' and "is_active"`,
    );
    expect(menu.route_path).toBe('/cashier/daily-report');
  });

  it('AC-AU-02: a tenant actor only reads its own tenant audit rows', async () => {
    const result = await app.get(AuditService).list({ tenantId: tenantB }, await actor(owner));
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.every((row) => row.tenantId === tenant)).toBe(true);
  });

  it('PB-01: a branch-limited admin manages only users inside its own branches', async () => {
    const admin = await mkMember('Admin JDA', tenant, role.ADMIN, BranchAccessType.Single, [jda]);
    const inJda = await mkMember('Kasir JDA', tenant, role.KASIR, BranchAccessType.Single, [jda]);
    const adminMulti = await mkMember('Admin 2', tenant, role.ADMIN, BranchAccessType.Multiple, [
      jda,
      smt,
    ]);
    for (const id of [kasir, admin, inJda]) {
      await q(`insert into user_security (user_id) values ($1)`, [id]); // unlock needs the row
    }
    const adminA = await actor(admin);
    const users = app.get(UserAdminService);
    await expect(users.unlock(kasir, adminA)).rejects.toMatchObject({ status: 403 }); // SMT only
    await expect(users.unlock(owner, adminA)).rejects.toMatchObject({ status: 403 }); // ALL
    await expect(
      access.updateAccess(
        kasir,
        { roleId: role.KASIR, branchAccessType: BranchAccessType.Single, branchIds: [jda] },
        adminA,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      access.updateMembershipStatus(kasir, { status: TenantUserStatus.Inactive }, adminA),
    ).rejects.toMatchObject({ status: 403 });
    await expect(users.unlock(inJda, adminA)).resolves.toBeDefined();
    await expect(users.unlock(kasir, await actor(adminMulti))).resolves.toBeDefined();
    await expect(users.unlock(inJda, await actor(owner))).resolves.toBeDefined(); // ALL actor
  });

  it('PB-02: a branch-limited admin only sees users, sessions and logins inside its own branches', async () => {
    const admin = await mkMember('Admin V', tenant, role.ADMIN, BranchAccessType.Single, [jda]);
    const inJda = await mkMember('Kasir V', tenant, role.KASIR, BranchAccessType.Single, [jda]);
    const inSmt = await mkMember('Kasir V2', tenant, role.KASIR, BranchAccessType.Single, [smt]);
    const multi = await mkMember('Admin V2', tenant, role.ADMIN, BranchAccessType.Multiple, [
      jda,
      smt,
    ]);
    const mine = [admin, inJda, inSmt, multi, owner];
    for (const id of mine) {
      await mkSession(id);
      await q(
        `insert into login_history (user_id, tenant_id, login_result) values ($1, $2, 'success')`,
        [id, tenant],
      );
    }
    const users = app.get(UserAdminService);
    const sessions = app.get(AdminSessionService);
    const history = app.get(LoginHistoryService);
    const emptyQuery = { page: 1, limit: 100 } as any;
    const seen = async (a: ActorScope) => ({
      users: (await users.list(a)).map((c) => c.user.id).filter((id) => mine.includes(id)),
      sessions: (await sessions.list(emptyQuery, 'x', a)).items.map((s) => s.userId),
      logins: (await history.search(emptyQuery, a)).items.map((l) => l.userId),
    });
    const onlyMine = (ids: Array<string | null>) =>
      [...new Set(ids)].filter((id): id is string => !!id && mine.includes(id)).sort();

    const adminA = await actor(admin);
    const view = await seen(adminA);
    expect(onlyMine(view.users)).toEqual([admin, inJda].sort());
    expect(onlyMine(view.sessions)).toEqual([admin, inJda].sort());
    expect(onlyMine(view.logins)).toEqual([admin, inJda].sort());
    const page = await sessions.list({ page: 1, limit: 1 } as any, 'x', adminA);
    expect(page.meta.total).toBeGreaterThanOrEqual(2); // total counts only visible sessions
    expect(page.items).toHaveLength(1);
    await expect(users.detail(inJda, adminA)).resolves.toBeDefined();
    await expect(users.detail(admin, adminA)).resolves.toBeDefined(); // self
    await expect(users.detail(inSmt, adminA)).rejects.toMatchObject({ status: 404 });
    await expect(users.detail(owner, adminA)).rejects.toMatchObject({ status: 404 });
    await expect(access.getAccess(owner, adminA)).rejects.toMatchObject({ status: 404 });
    await expect(access.getAccess(inJda, adminA)).resolves.toBeDefined();

    const multiView = await seen(await actor(multi));
    expect(onlyMine(multiView.users)).toEqual([admin, inJda, inSmt, multi].sort());
    expect(onlyMine(multiView.sessions)).toEqual([admin, inJda, inSmt, multi].sort());

    const ownerView = await seen(await actor(owner));
    expect(onlyMine(ownerView.users)).toEqual([...mine].sort());
    expect(onlyMine(ownerView.sessions)).toEqual([...mine].sort());
    expect(onlyMine(ownerView.logins)).toEqual([...mine].sort());

    // GW-USR-03: audit rows follow the same range; company-level rows are ALL/platform only.
    const marker = `PB02-${tag}`;
    for (const [type, id] of [
      ['USER_ACCESS', inJda],
      ['USER_ACCESS', inSmt],
      ['USER_ACCESS', owner],
      ['ROLE', role.KASIR],
    ]) {
      await q(
        `insert into tenant_audit_log (tenant_id, actor_user_id, action, entity_type, entity_id)
         values ($1, $2, $3, $4, $5)`,
        [tenant, owner, marker, type, id],
      );
    }
    const audit = app.get(AuditLogController);
    const rows = async (a: ActorScope) =>
      (await audit.findAll({ page: 1, limit: 100 } as any, a)).items
        .filter((r) => r.action === marker)
        .map((r) => `${r.entityType}:${r.entityId}`)
        .sort();
    expect(await rows(adminA)).toEqual([`USER_ACCESS:${inJda}`]);
    expect(await rows(await actor(owner))).toHaveLength(4);
  });
});
