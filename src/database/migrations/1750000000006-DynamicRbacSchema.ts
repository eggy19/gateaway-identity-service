import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Dynamic RBAC & Hybrid Branch Access — structure + platform catalog (spec
 * `dokumentasi/portal/dynamic-rbac-spec-gateway.md` §7, Lampiran A/B; task G-01 + G-09 catalog part).
 * Existing user data is converted by the next migration (`1750000000007-DynamicRbacMigrateData`).
 */
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

type MenuSeed = readonly [
  code: string,
  name: string,
  audience: 'TENANT' | 'PLATFORM',
  parentCode: string | null,
  routePath: string | null,
  icon: string | null,
];

/** Lampiran A. Order in this list = sort order among siblings. */
export const DYNAMIC_RBAC_MENUS: readonly MenuSeed[] = [
  ['cashier', 'Kasir', 'TENANT', null, null, 'pi pi-wallet'],
  ['cashier_shift', 'Shift Saya', 'TENANT', 'cashier', '/cashier/shift', 'pi pi-clock'],
  ['cashier_pos', 'Layar POS', 'TENANT', 'cashier', '/cashier/pos', 'pi pi-shopping-cart'],
  ['cashier_sales', 'Riwayat Penjualan', 'TENANT', 'cashier', '/cashier/sales', 'pi pi-receipt'],
  ['cashier_shifts', 'Daftar Shift', 'TENANT', 'cashier', '/cashier/shifts', 'pi pi-list'],
  ['inventory', 'Inventory', 'TENANT', null, null, 'pi pi-box'],
  ['master_data', 'Master Data', 'TENANT', 'inventory', null, 'pi pi-database'],
  ['item', 'Item', 'TENANT', 'master_data', '/inventory/master-data/obat', 'pi pi-box'],
  [
    'category',
    'Kategori',
    'TENANT',
    'master_data',
    '/inventory/master-data/kategori',
    'pi pi-tags',
  ],
  ['unit', 'Satuan', 'TENANT', 'master_data', '/inventory/master-data/satuan', 'pi pi-th-large'],
  [
    'item_type',
    'Tipe Item',
    'TENANT',
    'master_data',
    '/inventory/master-data/tipe-item',
    'pi pi-list',
  ],
  [
    'supplier',
    'Supplier',
    'TENANT',
    'master_data',
    '/inventory/master-data/supplier',
    'pi pi-truck',
  ],
  [
    'drug_group',
    'Golongan Obat',
    'TENANT',
    'master_data',
    '/inventory/master-data/golongan-obat',
    'pi pi-verified',
  ],
  [
    'margin_setting',
    'Pengaturan Margin',
    'TENANT',
    'master_data',
    '/inventory/master-data/margin',
    'pi pi-percentage',
  ],
  ['purchasing', 'Purchasing', 'TENANT', 'inventory', null, 'pi pi-shopping-cart'],
  [
    'purchase_order',
    'Purchase Order',
    'TENANT',
    'purchasing',
    '/inventory/purchasing/purchase-orders',
    'pi pi-file-edit',
  ],
  [
    'goods_receipt',
    'Goods Receipt',
    'TENANT',
    'purchasing',
    '/inventory/purchasing/goods-receipts',
    'pi pi-inbox',
  ],
  ['stock_management', 'Management', 'TENANT', 'inventory', null, 'pi pi-cog'],
  [
    'stock',
    'Stock',
    'TENANT',
    'stock_management',
    '/inventory/management/stock',
    'pi pi-warehouse',
  ],
  ['batch', 'Batch', 'TENANT', 'stock_management', '/inventory/management/batch', 'pi pi-tags'],
  [
    'stock_movement',
    'Stock Movement',
    'TENANT',
    'stock_management',
    '/inventory/management/stock-movement',
    'pi pi-arrow-right-arrow-left',
  ],
  [
    'stock_opname',
    'Stock Opname',
    'TENANT',
    'stock_management',
    '/inventory/management/stock-opname',
    'pi pi-check-square',
  ],
  ['dispensing', 'Dispensing', 'TENANT', 'inventory', '/inventory/dispensing', 'pi pi-heart'],
  ['administration', 'Administrasi', 'TENANT', null, null, 'pi pi-shield'],
  [
    'tenant_profile',
    'Profil Tenant',
    'TENANT',
    'administration',
    '/admin/tenant',
    'pi pi-building',
  ],
  ['branch', 'Cabang', 'TENANT', 'administration', '/admin/cabang', 'pi pi-sitemap'],
  ['user', 'Pengguna', 'TENANT', 'administration', '/admin/pengguna', 'pi pi-users'],
  ['role', 'Role', 'TENANT', 'administration', '/admin/role', 'pi pi-id-card'],
  ['session', 'Sesi Aktif', 'TENANT', 'administration', '/admin/sesi', 'pi pi-desktop'],
  [
    'login_history',
    'Riwayat Login',
    'TENANT',
    'administration',
    '/admin/riwayat-login',
    'pi pi-history',
  ],
  ['audit_log', 'Log Audit', 'TENANT', 'administration', '/admin/log-audit', 'pi pi-file'],
  ['platform', 'Platform', 'PLATFORM', null, null, 'pi pi-server'],
  ['platform_tenant', 'Tenant', 'PLATFORM', 'platform', '/platform/tenant', 'pi pi-building'],
  ['platform_menu', 'Menu & Permission', 'PLATFORM', 'platform', '/platform/menu', 'pi pi-sitemap'],
  [
    'platform_role_template',
    'Role Template',
    'PLATFORM',
    'platform',
    '/platform/role-template',
    'pi pi-id-card',
  ],
];

/** Menus seeded inactive until their FE screen exists (Lampiran A). */
const INACTIVE_MENUS = ['audit_log'];

/** New permissions (spec §3.1): [code, description, isPlatform]. */
export const DYNAMIC_RBAC_NEW_PERMISSIONS: ReadonlyArray<readonly [string, string, boolean]> = [
  ['identity.platform_menu.read', 'Melihat katalog menu dan permission platform', true],
  ['identity.platform_menu.manage', 'Mengelola menu dan permission platform', true],
  ['identity.role_template.manage', 'Mengelola role template platform', true],
  ['identity.role.create', 'Membuat role tenant', false],
  ['identity.role.update', 'Mengubah role tenant', false],
  ['identity.role.delete', 'Menghapus role tenant', false],
  ['identity.audit_log.read', 'Melihat log audit akses tenant', false],
];

/** Permission -> [menu code, label] (Lampiran A). Order = sort order inside the menu. */
export const DYNAMIC_RBAC_PERMISSION_MENU: ReadonlyArray<readonly [string, string, string]> = [
  ['billing.shift.open', 'cashier_shift', 'Buka shift'],
  ['billing.shift.close', 'cashier_shift', 'Tutup shift'],
  ['billing.shift.read', 'cashier_shift', 'Lihat shift sendiri'],
  ['billing.sale.create', 'cashier_pos', 'Jual'],
  ['inventory.pos_item.read', 'cashier_pos', 'Cari item'],
  ['billing.sale.read', 'cashier_sales', 'Lihat penjualan sendiri'],
  ['billing.sale.read_all', 'cashier_sales', 'Lihat semua penjualan'],
  ['billing.shift.read_all', 'cashier_shifts', 'Lihat semua shift'],
  ['inventory.item.read', 'item', 'Lihat'],
  ['inventory.item.create', 'item', 'Tambah'],
  ['inventory.item.update', 'item', 'Ubah'],
  ['inventory.item.delete', 'item', 'Hapus'],
  ['inventory.item_price.manage', 'item', 'Ubah harga jual'],
  [
    'inventory.master_data.read',
    'category',
    'Lihat data referensi (kategori, satuan, tipe item, golongan)',
  ],
  [
    'inventory.master_data.manage',
    'category',
    'Kelola data referensi (kategori, satuan, tipe item, golongan)',
  ],
  ['inventory.supplier.read', 'supplier', 'Lihat'],
  ['inventory.supplier.manage', 'supplier', 'Kelola'],
  ['inventory.margin_setting.read', 'margin_setting', 'Lihat'],
  ['inventory.margin_setting.update', 'margin_setting', 'Ubah'],
  ['inventory.purchase_order.read', 'purchase_order', 'Lihat'],
  ['inventory.purchase_order.create', 'purchase_order', 'Buat'],
  ['inventory.purchase_order.submit', 'purchase_order', 'Ajukan'],
  ['inventory.purchase_order.approve', 'purchase_order', 'Setujui'],
  ['inventory.purchase_order.reject', 'purchase_order', 'Tolak'],
  ['inventory.purchase_order.cancel', 'purchase_order', 'Batalkan'],
  ['inventory.goods_receipt.read', 'goods_receipt', 'Lihat'],
  ['inventory.goods_receipt.create', 'goods_receipt', 'Buat'],
  ['inventory.goods_receipt.verify', 'goods_receipt', 'Verifikasi'],
  ['inventory.goods_receipt.delete', 'goods_receipt', 'Hapus draft'],
  ['inventory.stock.read', 'stock', 'Lihat stok, batch, mutasi'],
  ['inventory.stock.adjust', 'stock', 'Penyesuaian stok'],
  ['inventory.stock_opname.read', 'stock_opname', 'Lihat'],
  ['inventory.stock_opname.create', 'stock_opname', 'Buat'],
  ['inventory.stock_opname.finalize', 'stock_opname', 'Finalisasi'],
  ['inventory.dispensing.read', 'dispensing', 'Lihat'],
  ['inventory.dispensing.create', 'dispensing', 'Buat'],
  ['identity.tenant.read', 'tenant_profile', 'Lihat'],
  ['identity.branch.read', 'branch', 'Lihat'],
  ['identity.branch.create', 'branch', 'Tambah'],
  ['identity.branch.update', 'branch', 'Ubah'],
  ['identity.user.read', 'user', 'Lihat'],
  ['identity.user.create', 'user', 'Tambah'],
  ['identity.user.update', 'user', 'Ubah & aktif/nonaktif'],
  ['identity.user.unlock', 'user', 'Buka kunci akun'],
  ['identity.user_role.read', 'user', 'Lihat akses'],
  ['identity.user_role.assign', 'user', 'Atur role & akses cabang'],
  ['identity.user_role.revoke', 'user', 'Cabut role (tidak dipakai)'],
  ['identity.role.read', 'role', 'Lihat'],
  ['identity.role.create', 'role', 'Tambah'],
  ['identity.role.update', 'role', 'Ubah'],
  ['identity.role.delete', 'role', 'Hapus'],
  ['identity.session.read', 'session', 'Lihat'],
  ['identity.session.revoke', 'session', 'Paksa logout'],
  ['identity.login_history.read', 'login_history', 'Lihat'],
  ['identity.audit_log.read', 'audit_log', 'Lihat'],
  ['identity.tenant.create', 'platform_tenant', 'Tambah'],
  ['identity.tenant.update', 'platform_tenant', 'Ubah'],
  ['identity.platform_menu.read', 'platform_menu', 'Lihat'],
  ['identity.platform_menu.manage', 'platform_menu', 'Kelola'],
  ['identity.role_template.manage', 'platform_role_template', 'Kelola'],
];

/** Retired by AS-3 (one role per user: "change" replaces "revoke"). */
const DEACTIVATED_PERMISSIONS = ['identity.user_role.revoke'];

/** Lampiran B: names + permissions added to the former system roles. */
const TEMPLATE_NAMES: Record<string, string> = {
  SUPER_ADMIN: 'Admin Platform (CISO)',
  OWNER: 'Pemilik',
  ADMIN: 'Administrator',
  APOTEKER: 'Apoteker',
  KASIR: 'Kasir',
};
const TENANT_ADMIN_ADDITIONS = [
  'identity.role.create',
  'identity.role.update',
  'identity.role.delete',
  'identity.audit_log.read',
];
const TEMPLATE_ADDITIONS: Record<string, readonly string[]> = {
  SUPER_ADMIN: [
    ...TENANT_ADMIN_ADDITIONS,
    ...DYNAMIC_RBAC_NEW_PERMISSIONS.filter((p) => p[2]).map((p) => p[0]),
  ],
  OWNER: TENANT_ADMIN_ADDITIONS,
  ADMIN: TENANT_ADMIN_ADDITIONS,
};

export class DynamicRbacSchema1750000000006 implements MigrationInterface {
  name = 'DynamicRbacSchema1750000000006';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.createPlatformMenu(queryRunner);
    await this.extendPermission(queryRunner);
    await this.convertRoles(queryRunner);
    await this.createMembershipAndContext(queryRunner);
  }

  private async createPlatformMenu(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      create table "platform_menu" (
        "id" uuid not null default gen_random_uuid(),
        "parent_id" uuid,
        "code" varchar(50) not null,
        "name" varchar(100) not null,
        "audience" varchar(20) not null,
        "route_path" varchar(200),
        "icon" varchar(50),
        "sort_order" int not null default 0,
        "is_active" boolean not null default true,
        "created_at" timestamptz not null default now(),
        "created_by" uuid,
        "updated_at" timestamptz not null default now(),
        "updated_by" uuid,
        "deleted_at" timestamptz,
        "deleted_by" uuid,
        constraint "pk_platform_menu" primary key ("id"),
        constraint "fk_platform_menu_parent" foreign key ("parent_id") references "platform_menu" ("id") on delete restrict,
        constraint "chk_platform_menu_audience" check ("audience" in ('TENANT', 'PLATFORM'))
      )
    `);
    await queryRunner.query(
      `create unique index "uq_platform_menu_code" on "platform_menu" ("code") where "deleted_at" is null`,
    );
    await queryRunner.query(
      `create index "idx_platform_menu_parent_sort" on "platform_menu" ("parent_id", "sort_order")`,
    );

    const sortByParent = new Map<string | null, number>();
    for (const [code, name, audience, parentCode, routePath, icon] of DYNAMIC_RBAC_MENUS) {
      const sort = sortByParent.get(parentCode) ?? 0;
      sortByParent.set(parentCode, sort + 1);
      await queryRunner.query(
        `insert into "platform_menu" ("parent_id", "code", "name", "audience", "route_path", "icon", "sort_order", "is_active", "created_by", "updated_by")
         values ((select "id" from "platform_menu" where "code" = $1), $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
        [
          parentCode,
          code,
          name,
          audience,
          routePath,
          icon,
          sort,
          !INACTIVE_MENUS.includes(code),
          SYSTEM_ACTOR,
        ],
      );
    }
  }

  private async extendPermission(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      alter table "permission"
        add column "menu_id" uuid,
        add column "name" varchar(100),
        add column "is_active" boolean not null default true,
        add column "sort_order" int not null default 0
    `);
    for (const [code, description, isPlatform] of DYNAMIC_RBAC_NEW_PERMISSIONS) {
      const [service, resource, action] = code.split('.');
      await queryRunner.query(
        `insert into "permission" ("code", "service", "resource", "action", "description", "is_platform", "created_by", "updated_by")
         values ($1, $2, $3, $4, $5, $6, $7, $7)`,
        [code, service, resource, action, description, isPlatform, SYSTEM_ACTOR],
      );
    }
    let sort = 0;
    let previousMenu = '';
    for (const [code, menuCode, label] of DYNAMIC_RBAC_PERMISSION_MENU) {
      sort = menuCode === previousMenu ? sort + 1 : 0;
      previousMenu = menuCode;
      await queryRunner.query(
        `update "permission" set "menu_id" = (select "id" from "platform_menu" where "code" = $2),
           "name" = $3, "sort_order" = $4, "updated_by" = $5, "updated_at" = now()
         where "code" = $1 and "deleted_at" is null`,
        [code, menuCode, label, sort, SYSTEM_ACTOR],
      );
    }
    await queryRunner.query(
      `update "permission" set "is_active" = false, "updated_by" = $2, "updated_at" = now() where "code" = any($1::text[])`,
      [DEACTIVATED_PERMISSIONS, SYSTEM_ACTOR],
    );

    const [unmapped] = (await queryRunner.query(
      `select count(*)::int as "count" from "permission" where "menu_id" is null and "deleted_at" is null`,
    )) as Array<{ count: number }>;
    if (unmapped.count > 0) {
      throw new Error(`DynamicRbacSchema: ${unmapped.count} permission(s) have no menu mapping`);
    }
    await queryRunner.query(`
      alter table "permission"
        alter column "menu_id" set not null,
        alter column "name" set not null,
        add constraint "fk_permission_menu" foreign key ("menu_id") references "platform_menu" ("id") on delete restrict
    `);
    await queryRunner.query(`create index "idx_permission_menu_id" on "permission" ("menu_id")`);
  }

  /** Former BRANCH system roles become CISO templates (Lampiran B); roles may now belong to tenants. */
  private async convertRoles(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table "role" drop constraint "chk_role_scope"`);
    await queryRunner.query(
      `update "role" set "scope" = 'TEMPLATE', "is_system" = false, "updated_by" = $1, "updated_at" = now()
       where "scope" = 'BRANCH' and "tenant_id" is null`,
      [SYSTEM_ACTOR],
    );
    // Tenant-owned custom roles of the old model (rare) become tenant roles.
    await queryRunner.query(
      `update "role" set "scope" = 'TENANT' where "scope" = 'BRANCH' and "tenant_id" is not null`,
    );
    await queryRunner.query(`
      alter table "role"
        add constraint "chk_role_scope" check ("scope" in ('PLATFORM', 'TEMPLATE', 'TENANT')),
        add constraint "chk_role_scope_tenant" check (("scope" = 'TENANT') = ("tenant_id" is not null)),
        add constraint "uq_role_id_tenant" unique ("id", "tenant_id")
    `);
    await queryRunner.query(
      `create unique index "uq_role_tenant_name" on "role" ("tenant_id", lower("name")) where "deleted_at" is null and "scope" = 'TENANT'`,
    );

    for (const [code, name] of Object.entries(TEMPLATE_NAMES)) {
      await queryRunner.query(
        `update "role" set "name" = $2 where "code" = $1 and "tenant_id" is null and "deleted_at" is null`,
        [code, name],
      );
    }
    for (const [roleCode, permissionCodes] of Object.entries(TEMPLATE_ADDITIONS)) {
      await queryRunner.query(
        `insert into "role_permission" ("role_id", "permission_id", "created_by", "updated_by")
         select r."id", p."id", $3, $3
         from "role" r
         join "permission" p on p."code" = any($2::text[]) and p."deleted_at" is null
         where r."code" = $1 and r."tenant_id" is null and r."deleted_at" is null
           and not exists (select 1 from "role_permission" x
                           where x."role_id" = r."id" and x."permission_id" = p."id" and x."deleted_at" is null)`,
        [roleCode, permissionCodes, SYSTEM_ACTOR],
      );
    }
  }

  private async createMembershipAndContext(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      create table "tenant_user" (
        "id" uuid not null default gen_random_uuid(),
        "tenant_id" uuid not null,
        "user_id" uuid not null,
        "branch_access_type" varchar(20) not null,
        "status" varchar(20) not null default 'active',
        "created_at" timestamptz not null default now(),
        "created_by" uuid,
        "updated_at" timestamptz not null default now(),
        "updated_by" uuid,
        "deleted_at" timestamptz,
        "deleted_by" uuid,
        constraint "pk_tenant_user" primary key ("id"),
        constraint "fk_tenant_user_tenant" foreign key ("tenant_id") references "tenant" ("id") on delete restrict,
        constraint "fk_tenant_user_user" foreign key ("user_id") references "user" ("id") on delete restrict,
        constraint "chk_tenant_user_access" check ("branch_access_type" in ('SINGLE_BRANCH', 'MULTIPLE_BRANCH', 'ALL_BRANCHES')),
        constraint "chk_tenant_user_status" check ("status" in ('active', 'inactive'))
      )
    `);
    await queryRunner.query(
      `create unique index "uq_tenant_user_user" on "tenant_user" ("user_id") where "deleted_at" is null`,
    );
    await queryRunner.query(
      `create index "idx_tenant_user_tenant_id" on "tenant_user" ("tenant_id")`,
    );

    // user_branch becomes the permanent branch scope (§7.6).
    await queryRunner.query(`alter table "user_branch" add column "tenant_id" uuid`);
    await queryRunner.query(`drop index "uq_user_branch_user_branch"`);
    await queryRunner.query(
      `update "user_branch" ub set "tenant_id" = b."tenant_id" from "branch" b where b."id" = ub."branch_id"`,
    );
    await queryRunner.query(`
      alter table "user_branch"
        alter column "tenant_id" set not null,
        add constraint "fk_user_branch_branch_tenant" foreign key ("branch_id", "tenant_id") references "branch" ("id", "tenant_id") on delete restrict
    `);
    await queryRunner.query(
      `create unique index "uq_user_branch_user_branch" on "user_branch" ("user_id", "branch_id") where "deleted_at" is null`,
    );

    await queryRunner.query(`
      create table "session_context" (
        "session_id" uuid not null,
        "active_branch_id" uuid,
        "updated_at" timestamptz not null default now(),
        constraint "pk_session_context" primary key ("session_id"),
        constraint "fk_session_context_session" foreign key ("session_id") references "session" ("id") on delete cascade,
        constraint "fk_session_context_branch" foreign key ("active_branch_id") references "branch" ("id") on delete restrict
      )
    `);

    await queryRunner.query(`
      create table "tenant_audit_log" (
        "id" uuid not null default gen_random_uuid(),
        "tenant_id" uuid,
        "actor_user_id" uuid not null,
        "action" varchar(60) not null,
        "entity_type" varchar(40) not null,
        "entity_id" uuid not null,
        "before" jsonb,
        "after" jsonb,
        "request_id" varchar(100),
        "created_at" timestamptz not null default now(),
        constraint "pk_tenant_audit_log" primary key ("id")
      )
    `);
    await queryRunner.query(
      `create index "idx_tenant_audit_log_tenant_created" on "tenant_audit_log" ("tenant_id", "created_at")`,
    );
    await queryRunner.query(
      `create index "idx_tenant_audit_log_entity" on "tenant_audit_log" ("entity_type", "entity_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table "tenant_audit_log"`);
    await queryRunner.query(`drop table "session_context"`);
    await queryRunner.query(`drop index "uq_user_branch_user_branch"`);
    await queryRunner.query(`
      alter table "user_branch"
        drop constraint "fk_user_branch_branch_tenant",
        drop column "tenant_id"
    `);
    await queryRunner.query(
      `create unique index "uq_user_branch_user_branch" on "user_branch" ("user_id", "branch_id")`,
    );
    await queryRunner.query(`drop table "tenant_user"`);

    await queryRunner.query(
      `delete from "role_permission" rp using "role" r, "permission" p
       where rp."role_id" = r."id" and rp."permission_id" = p."id"
         and r."tenant_id" is null and p."code" = any($1::text[])`,
      [[...TENANT_ADMIN_ADDITIONS, ...DYNAMIC_RBAC_NEW_PERMISSIONS.map((p) => p[0])]],
    );
    await queryRunner.query(`drop index "uq_role_tenant_name"`);
    await queryRunner.query(`
      alter table "role"
        drop constraint "uq_role_id_tenant",
        drop constraint "chk_role_scope_tenant",
        drop constraint "chk_role_scope"
    `);
    await queryRunner.query(
      `update "role" set "scope" = 'BRANCH', "is_system" = true where "scope" = 'TEMPLATE' and "tenant_id" is null`,
    );
    await queryRunner.query(`update "role" set "scope" = 'BRANCH' where "scope" = 'TENANT'`);
    await queryRunner.query(
      `alter table "role" add constraint "chk_role_scope" check ("scope" in ('PLATFORM', 'BRANCH'))`,
    );

    await queryRunner.query(`delete from "permission" where "code" = any($1::text[])`, [
      DYNAMIC_RBAC_NEW_PERMISSIONS.map((p) => p[0]),
    ]);
    await queryRunner.query(`
      alter table "permission"
        drop constraint "fk_permission_menu",
        drop column "menu_id",
        drop column "name",
        drop column "is_active",
        drop column "sort_order"
    `);
    await queryRunner.query(`drop table "platform_menu"`);
  }
}
