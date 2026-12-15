import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * GW-V1 — permission void, rekonsiliasi & rekap harian + menu Kasir › Rekap Harian
 * (spec void-dan-laporan-shift §3.2/§5.6, Lampiran A.2/B.2 spec Gateway). JWT/claim tidak berubah.
 *
 * Beda dengan 1750000000008: grant HANYA ke role TEMPLATE. Role tenant yang sudah ada tidak
 * otomatis mendapat grant (Q-03/BR-TPL-04, AC-PV-01); tenant DEV Egsa lewat reset + seed:egsa
 * (seed menyalin grant dari template), tenant lain lewat layar Role.
 */
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';
const MENU = { code: 'cashier_daily_report', name: 'Rekap Harian', route: '/cashier/daily-report' };

/** [code, menu code, label] */
const PERMISSIONS: ReadonlyArray<readonly [string, string, string]> = [
  ['billing.sale.void', 'cashier_sales', 'Batalkan penjualan'],
  ['billing.sale.reconcile', 'cashier_sales', 'Periksa & selesaikan rekonsiliasi'],
  ['billing.report.read', MENU.code, 'Lihat, cetak & ekspor rekap harian'],
];

const GRANTS: Record<string, readonly string[]> = {
  OWNER: ['billing.sale.void', 'billing.sale.reconcile', 'billing.report.read'],
  ADMIN: ['billing.report.read'],
  APOTEKER: ['billing.sale.void', 'billing.sale.reconcile', 'billing.report.read'],
};

export class VoidReportPermissions1750000000009 implements MigrationInterface {
  name = 'VoidReportPermissions1750000000009';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `insert into "platform_menu" ("parent_id", "code", "name", "audience", "route_path", "icon", "sort_order", "is_active", "created_by", "updated_by")
       select p."id", $1::varchar, $2, 'TENANT', $3, 'pi pi-chart-bar',
              coalesce((select max(s."sort_order") + 1 from "platform_menu" s where s."parent_id" = p."id"), 0),
              true, $4, $4
       from "platform_menu" p where p."code" = 'cashier' and p."deleted_at" is null
         and not exists (select 1 from "platform_menu" x where x."code" = $1 and x."deleted_at" is null)`,
      [MENU.code, MENU.name, MENU.route, SYSTEM_ACTOR],
    );
    for (const [code, menuCode, label] of PERMISSIONS) {
      const [service, resource, action] = code.split('.');
      await queryRunner.query(
        `insert into "permission" ("code", "service", "resource", "action", "description", "is_platform", "menu_id", "name", "sort_order", "created_by", "updated_by")
         select $1, $2, $3, $4, $5, false, m."id", $5,
                coalesce((select max(p."sort_order") + 1 from "permission" p where p."menu_id" = m."id"), 0), $7, $7
         from "platform_menu" m where m."code" = $6 and m."deleted_at" is null
         on conflict do nothing`,
        [code, service, resource, action, label, menuCode, SYSTEM_ACTOR],
      );
    }
    const [missing] = (await queryRunner.query(
      `select count(*)::int as "count" from "permission" where "code" = any($1::text[]) and "deleted_at" is null`,
      [PERMISSIONS.map((p) => p[0])],
    )) as Array<{ count: number }>;
    if (missing.count !== PERMISSIONS.length) {
      throw new Error('VoidReportPermissions: permission/menu tidak lengkap setelah insert');
    }

    for (const [roleCode, codes] of Object.entries(GRANTS)) {
      await queryRunner.query(
        `insert into "role_permission" ("role_id", "permission_id", "created_by", "updated_by")
         select r."id", p."id", $3, $3
         from "role" r
         join "permission" p on p."code" = any($2::text[]) and p."deleted_at" is null
         where r."code" = $1 and r."scope" = 'TEMPLATE' and r."deleted_at" is null
           and not exists (select 1 from "role_permission" x
                           where x."role_id" = r."id" and x."permission_id" = p."id" and x."deleted_at" is null)`,
        [roleCode, codes, SYSTEM_ACTOR],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const codes = PERMISSIONS.map((p) => p[0]);
    await queryRunner.query(
      `delete from "role_permission" where "permission_id" in (select "id" from "permission" where "code" = any($1::text[]))`,
      [codes],
    );
    await queryRunner.query(`delete from "permission" where "code" = any($1::text[])`, [codes]);
    await queryRunner.query(`delete from "platform_menu" where "code" = $1`, [MENU.code]);
  }
}
