import { seedEgsaPharmacy, EGSA_TENANT_ID } from './egsa-pharmacy.seed';

describe('seedEgsaPharmacy', () => {
  const run = async (): Promise<Array<[string, unknown[]]>> => {
    const calls: Array<[string, unknown[]]> = [];
    await seedEgsaPharmacy({
      query: (sql: string, params?: unknown[]) => {
        calls.push([sql, params ?? []]);
        return Promise.resolve([]);
      },
    });
    return calls;
  };

  it('seeds 1 tenant, tenant roles, 3 branches, 12 users and only inserts (never deletes)', async () => {
    const calls = await run();
    const count = (table: string): number =>
      calls.filter(([sql]) => sql.includes(`INSERT INTO "${table}"`)).length;

    expect(count('tenant')).toBe(1);
    expect(count('role')).toBe(1);
    expect(count('role_permission')).toBe(1);
    expect(count('branch')).toBe(3);
    for (const table of ['user', 'account', 'user_security', 'tenant_user', 'user_role']) {
      expect(count(table)).toBe(12);
    }
    // OWNER = ALL_BRANCHES: no scope row (Dynamic RBAC BR-BR-03).
    expect(count('user_branch')).toBe(9);
    expect(calls.some(([sql]) => /\b(DELETE|UPDATE|DROP)\b/.test(sql))).toBe(false);
  });

  it('is idempotent: every insert is guarded, tenant uses the fixed id', async () => {
    const calls = await run();
    for (const [sql] of calls) {
      expect(sql).toMatch(/ON CONFLICT .* DO NOTHING|NOT EXISTS/);
    }
    expect(calls[0][1][0]).toBe(EGSA_TENANT_ID);
    const userRoleParams = calls
      .filter(([sql]) => sql.includes('INSERT INTO "user_role"'))
      .map(([, p]) => p[3]);
    expect(userRoleParams.slice(0, 4)).toEqual(['OWNER', 'ADMIN', 'APOTEKER', 'KASIR']);
  });
});
