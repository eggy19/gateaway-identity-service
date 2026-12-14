import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * GW-PRM-01 — permission baru CR katalog item tenant (spec katalog-item-tenant-spec-bagian-2 §3.1/§3.4,
 * BR-PRM-05; KR-02, KC-09, KC-10, KC-01 opsi A). Kode final (M-04). JWT/claim tidak berubah.
 *
 * Grant ke role template (OWNER/ADMIN/APOTEKER) DAN, satu kali, ke role TENANT yang `code`-nya sama
 * di tenant yang sudah ada: perubahan template tidak menjalar (Q-03), padahal permission ini fitur
 * baru yang harus bisa dipakai tenant demo (spec katalog §8.2 "Tenant yang sudah ada", T-10).
 * APOTEKER sengaja TIDAK diberi `*_default` (KR-02: OWNER saja).
 * Billing tidak punya menu sendiri: tarif PPN tampil di layar Pengaturan Margin (mockup, FE-12).
 */
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

/** [code, menu code, label] */
const PERMISSIONS: ReadonlyArray<readonly [string, string, string]> = [
  ['inventory.item_price.manage_default', 'item', 'Ubah harga pusat'],
  ['inventory.item_branch.manage', 'item', 'Kelola item di cabang'],
  ['inventory.margin_setting.update_default', 'margin_setting', 'Ubah margin pusat'],
  ['billing.setting.read', 'margin_setting', 'Lihat tarif PPN cabang'],
  ['billing.setting.update', 'margin_setting', 'Ubah tarif PPN cabang'],
];

const GRANTS: Record<string, readonly string[]> = {
  OWNER: PERMISSIONS.map((p) => p[0]),
  ADMIN: ['inventory.item_branch.manage', 'billing.setting.read'],
  APOTEKER: ['inventory.item_branch.manage', 'billing.setting.read'],
};

export class CatalogItemPermissions1750000000008 implements MigrationInterface {
  name = 'CatalogItemPermissions1750000000008';

  public async up(queryRunner: QueryRunner): Promise<void> {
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
      throw new Error('CatalogItemPermissions: permission/menu tidak lengkap setelah insert');
    }

    for (const [roleCode, codes] of Object.entries(GRANTS)) {
      await queryRunner.query(
        `insert into "role_permission" ("role_id", "permission_id", "created_by", "updated_by")
         select r."id", p."id", $3, $3
         from "role" r
         join "permission" p on p."code" = any($2::text[]) and p."deleted_at" is null
         where r."code" = $1 and r."scope" in ('TEMPLATE', 'TENANT') and r."deleted_at" is null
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
  }
}
