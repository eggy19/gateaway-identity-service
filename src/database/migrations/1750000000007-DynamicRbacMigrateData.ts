import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Dynamic RBAC — converts existing data to the tenant-wide model (spec §8.5, task G-02):
 * 1. every live tenant gets a copy of every active template (BR-TPL-03);
 * 2. every user with live per-branch roles gets one membership + one tenant role. Several role
 *    codes collapse into one combined role (e.g. APOTEKER_KASIR) so no permission is lost;
 * 3. OWNER -> ALL_BRANCHES, otherwise SINGLE/MULTIPLE from the live `user_branch` rows;
 * 4. user_role is tenant-wide from now on (branch_id only on historical rows).
 *
 * Rows retired here are soft-deleted with `deleted_by = MIGRATION_ACTOR`, which `down()` uses
 * to restore them.
 */
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';
const MIGRATION_ACTOR = '00000000-0000-0000-0000-00000000d1b7';

interface MemberRow {
  user_id: string;
  tenant_id: string;
  role_codes: string[];
  branch_count: number;
}

export class DynamicRbacMigrateData1750000000007 implements MigrationInterface {
  name = 'DynamicRbacMigrateData1750000000007';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Tenant-wide rows (tenant set, branch NULL) violate the old per-branch CHECK.
    await queryRunner.query(
      `alter table "user_role" drop constraint "chk_user_role_tenant_branch"`,
    );
    await this.copyTemplatesToTenants(queryRunner);
    await this.assertOneTenantPerUser(queryRunner);

    const members = (await queryRunner.query(`
      with tenant_members as (
        select ub."user_id", ub."tenant_id" from "user_branch" ub where ub."deleted_at" is null
        union
        select ur."user_id", ur."tenant_id" from "user_role" ur
        where ur."deleted_at" is null and ur."tenant_id" is not null
      )
      select m."user_id", m."tenant_id",
        coalesce((select array_agg(distinct r."code" order by r."code")
                  from "user_role" ur join "role" r on r."id" = ur."role_id"
                  where ur."user_id" = m."user_id" and ur."tenant_id" = m."tenant_id"
                    and ur."deleted_at" is null and r."deleted_at" is null), '{}') as "role_codes",
        (select count(*)::int from "user_branch" ub
         where ub."user_id" = m."user_id" and ub."tenant_id" = m."tenant_id" and ub."deleted_at" is null) as "branch_count"
      from tenant_members m
    `)) as MemberRow[];

    const combined: string[] = [];
    for (const member of members) {
      const tenantRoleId =
        member.role_codes.length > 0 ? await this.tenantRoleFor(queryRunner, member) : null;
      if (member.role_codes.length > 1) {
        combined.push(`${member.user_id} -> ${member.role_codes.join('_')}`);
      }
      await this.convertMember(queryRunner, member, tenantRoleId);
    }

    await queryRunner.query(
      `alter table "user_role" add constraint "chk_user_role_no_branch" check ("branch_id" is null or "deleted_at" is not null)`,
    );
    await queryRunner.query(
      `create unique index "uq_user_role_user_tenant" on "user_role" ("user_id", "tenant_id") where "deleted_at" is null and "tenant_id" is not null`,
    );
    // Spec §7.5: a tenant role is only assignable inside its own tenant. NOT VALID skips the old,
    // soft-deleted rows that still point at former system roles; every new row is checked.
    await queryRunner.query(
      `alter table "user_role" add constraint "fk_user_role_role_tenant" foreign key ("role_id", "tenant_id") references "role" ("id", "tenant_id") not valid`,
    );

    if (combined.length > 0) {
      // Spec §8.5: list users whose former per-branch roles were merged (wider access per branch).
      console.log(`[DynamicRbacMigrateData] combined roles:\n  ${combined.join('\n  ')}`);
    }
  }

  /**
   * BR-TPL-02 for existing tenants. A tenant that already owns a role with the template's code or
   * name (a former tenant BRANCH role) keeps its own role; only freshly inserted copies get the
   * template's permissions.
   */
  private async copyTemplatesToTenants(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `with inserted as (
         insert into "role" ("tenant_id", "code", "name", "description", "scope", "is_system", "status", "created_by", "updated_by")
         select t."id", r."code", r."name", r."description", 'TENANT', false, 'active', $1, $1
         from "tenant" t cross join "role" r
         where t."deleted_at" is null and r."scope" = 'TEMPLATE' and r."status" = 'active' and r."deleted_at" is null
           and not exists (
             select 1 from "role" x
             where x."tenant_id" = t."id" and x."deleted_at" is null
               and (x."code" = r."code" or lower(x."name") = lower(r."name"))
           )
         returning "id", "code"
       )
       insert into "role_permission" ("role_id", "permission_id", "created_by", "updated_by")
       select i."id", rp."permission_id", $1, $1
       from inserted i
       join "role" tpl on tpl."code" = i."code" and tpl."scope" = 'TEMPLATE' and tpl."deleted_at" is null
       join "role_permission" rp on rp."role_id" = tpl."id" and rp."deleted_at" is null`,
      [SYSTEM_ACTOR],
    );
  }

  private async assertOneTenantPerUser(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(`
      select x."user_id" from (
        select "user_id", "tenant_id" from "user_branch" where "deleted_at" is null
        union
        select "user_id", "tenant_id" from "user_role" where "deleted_at" is null and "tenant_id" is not null
      ) x group by x."user_id" having count(distinct x."tenant_id") > 1
    `)) as Array<{ user_id: string }>;
    if (rows.length > 0) {
      throw new Error(
        `DynamicRbacMigrateData: users in more than one tenant (not supported, Q-08): ${rows
          .map((row) => row.user_id)
          .join(', ')}`,
      );
    }
  }

  /** Tenant role with the same code, or a combined role holding the union of permissions. */
  private async tenantRoleFor(queryRunner: QueryRunner, member: MemberRow): Promise<string> {
    const code = member.role_codes.join('_');
    const [existing] = (await queryRunner.query(
      `select "id" from "role" where "tenant_id" = $1 and "code" = $2 and "deleted_at" is null`,
      [member.tenant_id, code],
    )) as Array<{ id: string }>;
    if (existing) return existing.id;

    const parts = (await queryRunner.query(
      `select "name" from "role" where "tenant_id" = $1 and "code" = any($2::text[]) and "deleted_at" is null order by "code"`,
      [member.tenant_id, member.role_codes],
    )) as Array<{ name: string }>;
    const [created] = (await queryRunner.query(
      `insert into "role" ("tenant_id", "code", "name", "description", "scope", "is_system", "status", "created_by", "updated_by")
       values ($1, $2, $3, 'Gabungan role lama per cabang (migrasi Dynamic RBAC)', 'TENANT', false, 'active', $4, $4)
       returning "id"`,
      [member.tenant_id, code, parts.map((part) => part.name).join(' + '), SYSTEM_ACTOR],
    )) as Array<{ id: string }>;
    await queryRunner.query(
      `insert into "role_permission" ("role_id", "permission_id", "created_by", "updated_by")
       select distinct $1::uuid, rp."permission_id", $4::uuid, $4::uuid
       from "role" r join "role_permission" rp on rp."role_id" = r."id" and rp."deleted_at" is null
       where r."tenant_id" = $2 and r."code" = any($3::text[]) and r."deleted_at" is null`,
      [created.id, member.tenant_id, member.role_codes, SYSTEM_ACTOR],
    );
    return created.id;
  }

  private async convertMember(
    queryRunner: QueryRunner,
    member: MemberRow,
    tenantRoleId: string | null,
  ): Promise<void> {
    const isOwner = member.role_codes.includes('OWNER');
    const accessType = isOwner
      ? 'ALL_BRANCHES'
      : member.branch_count > 1
        ? 'MULTIPLE_BRANCH'
        : 'SINGLE_BRANCH';
    await queryRunner.query(
      `insert into "tenant_user" ("tenant_id", "user_id", "branch_access_type", "status", "created_by", "updated_by")
       values ($1, $2, $3, 'active', $4, $4)`,
      [member.tenant_id, member.user_id, accessType, SYSTEM_ACTOR],
    );
    if (isOwner) {
      await queryRunner.query(
        `update "user_branch" set "deleted_at" = now(), "deleted_by" = $3
         where "user_id" = $1 and "tenant_id" = $2 and "deleted_at" is null`,
        [member.user_id, member.tenant_id, MIGRATION_ACTOR],
      );
    }
    await queryRunner.query(
      `update "user_role" set "deleted_at" = now(), "deleted_by" = $3
       where "user_id" = $1 and "tenant_id" = $2 and "deleted_at" is null`,
      [member.user_id, member.tenant_id, MIGRATION_ACTOR],
    );
    if (tenantRoleId) {
      await queryRunner.query(
        `insert into "user_role" ("user_id", "role_id", "tenant_id", "branch_id", "created_by", "updated_by")
         values ($1, $2, $3, null, $4, $4)`,
        [member.user_id, tenantRoleId, member.tenant_id, SYSTEM_ACTOR],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table "user_role" drop constraint "fk_user_role_role_tenant"`);
    await queryRunner.query(`drop index "uq_user_role_user_tenant"`);
    await queryRunner.query(`alter table "user_role" drop constraint "chk_user_role_no_branch"`);
    // Tenant-wide rows (created after the migration as well) have no per-branch meaning: remove them.
    await queryRunner.query(
      `delete from "user_role" where "tenant_id" is not null and "branch_id" is null`,
    );
    await queryRunner.query(
      `update "user_role" set "deleted_at" = null, "deleted_by" = null where "deleted_by" = $1`,
      [MIGRATION_ACTOR],
    );
    await queryRunner.query(
      `alter table "user_role" add constraint "chk_user_role_tenant_branch" check (("tenant_id" is null) = ("branch_id" is null))`,
    );
    await queryRunner.query(
      `update "user_branch" set "deleted_at" = null, "deleted_by" = null where "deleted_by" = $1`,
      [MIGRATION_ACTOR],
    );
    await queryRunner.query(`delete from "tenant_user"`);
    await queryRunner.query(
      `delete from "role_permission" rp using "role" r where rp."role_id" = r."id" and r."scope" = 'TENANT'`,
    );
    await queryRunner.query(`delete from "role" where "scope" = 'TENANT'`);
  }
}
