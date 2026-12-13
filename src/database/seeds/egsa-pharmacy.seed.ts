/**
 * Seed data DEV/UAT: tenant "Egsa Pharmacy Indonesia" dengan 3 cabang
 * (Egsa Simatupang = main/pusat, Egsa Juanda, Egsa Sudirman) dan satu akun per role
 * cabang (OWNER, ADMIN, APOTEKER, KASIR) di tiap cabang — 12 akun.
 *
 * Dipindah dari migration 1750000000005 (DF-02a): seed demo tidak boleh jalan di
 * staging/prod. Dijalankan lewat `npm run seed:egsa` (lihat run-egsa-seed.ts); idempoten
 * (ON CONFLICT DO NOTHING / NOT EXISTS), tidak menghapus data.
 *
 * Model Dynamic RBAC (jalankan setelah migration 1750000000006/7): tenant mendapat salinan
 * role template (role TENANT), setiap akun punya satu tenant_user + satu role tenant.
 * OWNER = ALL_BRANCHES (tanpa user_branch, memilih cabang aktif setelah login); role lain =
 * SINGLE_BRANCH di cabangnya.
 *
 * Password tidak disimpan di repo: hanya hash Argon2id (sama dengan auth-options.ts).
 * Daftar akun & password: dokumentasi/deployment/development/2.9.dev-seed-egsa-pharmacy.md.
 *
 * ID scheme (v4 valid): tenant e65a0001-…, branch e65a0002-…-00000000000{B},
 * user e65a0003-…-0000000000{B}{R}, account e65a0004-…-0000000000{B}{R}
 * (B = 1 Simatupang, 2 Juanda, 3 Sudirman; R = 1 OWNER, 2 ADMIN, 3 APOTEKER, 4 KASIR).
 */
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';
export const EGSA_TENANT_ID = 'e65a0001-0000-4000-8000-000000000001';

export const EGSA_BRANCHES = [
  { n: 1, slug: 'simatupang', name: 'Egsa Simatupang', code: 'SMT' },
  { n: 2, slug: 'juanda', name: 'Egsa Juanda', code: 'JDA' },
  { n: 3, slug: 'sudirman', name: 'Egsa Sudirman', code: 'SDM' },
] as const;

/** Hash Argon2id (m=65536,t=3,p=4) per role; plaintext hanya di dokumen seed. */
export const EGSA_ROLES = [
  {
    n: 1,
    code: 'OWNER',
    label: 'Pemilik',
    hash: '$argon2id$v=19$m=65536,t=3,p=4$wYJiiK7PzL2sHVYW1p9vTQ$XWGSsZlzgl3GlgsG9tBdKWNkMKuCwoe0A0TpjpY2Gwc',
  },
  {
    n: 2,
    code: 'ADMIN',
    label: 'Admin',
    hash: '$argon2id$v=19$m=65536,t=3,p=4$21BdsOEVVSJNT3gawoCaww$7S3kWevb7DDLV897aTvHDI7bn7u3m2WQ+BvrYL+X0NY',
  },
  {
    n: 3,
    code: 'APOTEKER',
    label: 'Apoteker',
    hash: '$argon2id$v=19$m=65536,t=3,p=4$PEz3xYVDjamPVhM7yKy++w$D7ZfszoKXYvJ5VnmfGlSP7ciGlvovCAvL1naaCfvck8',
  },
  {
    n: 4,
    code: 'KASIR',
    label: 'Kasir',
    hash: '$argon2id$v=19$m=65536,t=3,p=4$KeU4N3gzMI+a+pEdw5/2IQ$HHp9tDazEDpQbVyvxMgTDRG2TZ9s4ZymjmW9LNM6th0',
  },
] as const;

const branchId = (b: number): string => `e65a0002-0000-4000-8000-00000000000${b}`;
const userId = (b: number, r: number): string => `e65a0003-0000-4000-8000-0000000000${b}${r}`;
const accountId = (b: number, r: number): string => `e65a0004-0000-4000-8000-0000000000${b}${r}`;

export async function seedEgsaPharmacy(queryRunner: {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}): Promise<void> {
  await queryRunner.query(
    `INSERT INTO "tenant" (id, name, code, status, created_by, updated_by, created_at, updated_at)
       VALUES ($1, $2, $3, 'active', $4, $4, NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`,
    [EGSA_TENANT_ID, 'Egsa Pharmacy Indonesia', 'EGSA', SYSTEM_ACTOR],
  );
  await seedTenantRoles(queryRunner);

  for (const branch of EGSA_BRANCHES) {
    await queryRunner.query(
      `INSERT INTO "branch" (id, tenant_id, name, code, status, created_by, updated_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'active', $5, $5, NOW(), NOW())
         ON CONFLICT (id) DO NOTHING`,
      [branchId(branch.n), EGSA_TENANT_ID, branch.name, branch.code, SYSTEM_ACTOR],
    );

    for (const role of EGSA_ROLES) {
      const uid = userId(branch.n, role.n);
      const email = `${role.code.toLowerCase()}.${branch.slug}@egsa.test`;

      await queryRunner.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", status, "createdAt", "updatedAt")
           VALUES ($1, $2, $3, true, 'active', NOW(), NOW())
           ON CONFLICT (id) DO NOTHING`,
        [uid, `${role.label} ${branch.name}`, email],
      );
      await queryRunner.query(
        `INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
           VALUES ($1, $2, 'credential', $3, $4, NOW(), NOW())
           ON CONFLICT (id) DO NOTHING`,
        [accountId(branch.n, role.n), uid, uid, role.hash],
      );
      await queryRunner.query(
        `INSERT INTO "user_security" (id, user_id, failed_login_count, created_by, updated_by, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, 0, $2, $2, NOW(), NOW())
           ON CONFLICT (user_id) DO NOTHING`,
        [uid, SYSTEM_ACTOR],
      );
      const isOwner = role.code === 'OWNER';
      await queryRunner.query(
        `INSERT INTO "tenant_user" (tenant_id, user_id, branch_access_type, status, created_by, updated_by)
           VALUES ($1, $2, $3, 'active', $4, $4)
           ON CONFLICT (user_id) WHERE deleted_at IS NULL DO NOTHING`,
        [EGSA_TENANT_ID, uid, isOwner ? 'ALL_BRANCHES' : 'SINGLE_BRANCH', SYSTEM_ACTOR],
      );
      if (!isOwner) {
        await queryRunner.query(
          `INSERT INTO "user_branch" (id, user_id, branch_id, tenant_id, is_primary, created_by, updated_by, created_at, updated_at)
             VALUES (gen_random_uuid(), $1, $2, $3, false, $4, $4, NOW(), NOW())
             ON CONFLICT (user_id, branch_id) WHERE deleted_at IS NULL DO NOTHING`,
          [uid, branchId(branch.n), EGSA_TENANT_ID, SYSTEM_ACTOR],
        );
      }
      await queryRunner.query(
        `INSERT INTO "user_role" ("user_id", "role_id", "tenant_id", "branch_id", "created_by", "updated_by")
           SELECT $1, r."id", $2, NULL, $3, $3
           FROM "role" r
           WHERE r."code" = $4 AND r."tenant_id" = $2 AND r."deleted_at" IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM "user_role" ur
               WHERE ur."user_id" = $1 AND ur."tenant_id" = $2 AND ur."deleted_at" IS NULL
             )`,
        [uid, EGSA_TENANT_ID, SYSTEM_ACTOR, role.code],
      );
    }
  }
}

/** BR-TPL-02 for the seed tenant: copy active templates that the tenant does not have yet. */
async function seedTenantRoles(queryRunner: {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}): Promise<void> {
  await queryRunner.query(
    `INSERT INTO "role" ("tenant_id", "code", "name", "description", "scope", "is_system", "status", "created_by", "updated_by")
       SELECT $1, t."code", t."name", t."description", 'TENANT', false, 'active', $2, $2
       FROM "role" t
       WHERE t."scope" = 'TEMPLATE' AND t."status" = 'active' AND t."deleted_at" IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM "role" r WHERE r."tenant_id" = $1 AND r."code" = t."code" AND r."deleted_at" IS NULL
         )`,
    [EGSA_TENANT_ID, SYSTEM_ACTOR],
  );
  await queryRunner.query(
    `INSERT INTO "role_permission" ("role_id", "permission_id", "created_by", "updated_by")
       SELECT r."id", rp."permission_id", $2, $2
       FROM "role" r
       JOIN "role" t ON t."code" = r."code" AND t."scope" = 'TEMPLATE' AND t."deleted_at" IS NULL
       JOIN "role_permission" rp ON rp."role_id" = t."id" AND rp."deleted_at" IS NULL
       WHERE r."tenant_id" = $1 AND r."deleted_at" IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM "role_permission" x
           WHERE x."role_id" = r."id" AND x."permission_id" = rp."permission_id" AND x."deleted_at" IS NULL
         )`,
    [EGSA_TENANT_ID, SYSTEM_ACTOR],
  );
}
