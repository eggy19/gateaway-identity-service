import { ConfigService } from '@nestjs/config';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// jose is ESM-only: replace SignJWT with a faithful compact-JWS builder (same header/claim
// layout, real Ed25519 signature via node:crypto) so the serialized length is real.
jest.mock('jose', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const crypto = require('node:crypto') as typeof import('node:crypto');
  const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
  class SignJWT {
    private header: Record<string, unknown> = {};
    constructor(private claims: Record<string, unknown>) {}
    setProtectedHeader(h: Record<string, unknown>) {
      this.header = h;
      return this;
    }
    setSubject(v: string) {
      this.claims = { ...this.claims, sub: v };
      return this;
    }
    setIssuer(v: string) {
      this.claims = { ...this.claims, iss: v };
      return this;
    }
    setAudience(v: string) {
      this.claims = { ...this.claims, aud: v };
      return this;
    }
    setIssuedAt() {
      this.claims = { ...this.claims, iat: Math.floor(Date.now() / 1000) };
      return this;
    }
    setExpirationTime() {
      this.claims = { ...this.claims, exp: Math.floor(Date.now() / 1000) + 300 };
      return this;
    }
    sign(key: import('node:crypto').KeyObject) {
      const input = `${b64(JSON.stringify(this.header))}.${b64(JSON.stringify(this.claims))}`;
      return Promise.resolve(`${input}.${b64(crypto.sign(null, Buffer.from(input), key))}`);
    }
  }
  return {
    SignJWT,
    importPKCS8: (pem: string) => Promise.resolve(crypto.createPrivateKey(pem)),
  };
});

import { InternalJwtService, type InternalJwtPayload } from './internal-jwt.service';
import { DYNAMIC_RBAC_PERMISSION_MENU } from '../../database/migrations/1750000000006-DynamicRbacSchema';

/**
 * Batas ukuran header X-User-Context (AC-D1B-07, BR-RT-03/BR-AB-06):
 * "8 KB" = 8192 byte pada NILAI header (bukan 8.000). Lihat amandemen-claim-branchIds.md.
 */
const HEADER_VALUE_LIMIT_BYTES = 8192;

// Katalog permission yang dikenal Gateway (seed migration Dynamic RBAC), tanpa duplikat.
// + 2 permission billing dari migration lain (report/void) agar total = 62 (angka OWNER Egsa menurut QA).
const CATALOG = [
  ...new Set([
    ...DYNAMIC_RBAC_PERMISSION_MENU.map(([code]) => code),
    'billing.report.read',
    'billing.sale.void',
  ]),
];

const uuids = (n: number) => Array.from({ length: n }, () => randomUUID());

describe('Internal JWT size vs header limit 8192 B (X-User-Context)', () => {
  let service: InternalJwtService;

  beforeAll(async () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const dir = mkdtempSync(join(tmpdir(), 'jwt-size-'));
    const keyPath = join(dir, 'private.pem');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const config = {
      getOrThrow: () => ({ privateKeyPath: keyPath, jwtTtlSeconds: 300 }),
    } as unknown as ConfigService;
    service = new InternalJwtService(config);
    await service.onModuleInit();
  });

  const measure = async (
    permissions: string[],
    branchCount: number,
    name = 'Nama Pengguna Panjang Egsa Pharmacy',
  ) => {
    const payload: InternalJwtPayload = {
      sub: randomUUID(),
      name,
      tenantId: randomUUID(),
      branchId: randomUUID(),
      roles: ['OWNER'],
      branchIds: uuids(branchCount),
      permissions,
      sessionId: randomUUID(),
      requestId: randomUUID(),
    };
    const jwt = await service.sign(payload, 'billing-service');
    const headerLine = `X-User-Context: ${jwt}`;
    const bytes = { jwt: Buffer.byteLength(jwt), headerValue: Buffer.byteLength(jwt) };
    // eslint-disable-next-line no-console
    console.info(
      `[jwt-size] perms=${permissions.length} branches=${branchCount} jwt=${bytes.jwt}B ` +
        `headerLine=${Buffer.byteLength(headerLine)}B (limit value ${HEADER_VALUE_LIMIT_BYTES}B)`,
    );
    return bytes.headerValue;
  };

  const perms = (n: number) => CATALOG.slice(0, n);

  it('catalog has at least 62 permissions (precondition for the Egsa OWNER estimate)', () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(62);
  });

  it('(a) 62 permissions + 3 branches (Egsa) stays under the limit', async () => {
    expect(await measure(perms(62), 3)).toBeLessThan(HEADER_VALUE_LIMIT_BYTES);
  });

  it('(b) 62 permissions + 100 branches stays under the limit', async () => {
    expect(await measure(perms(62), 100)).toBeLessThan(HEADER_VALUE_LIMIT_BYTES);
  });

  it('(c) whole catalog + 100 branches stays under the limit', async () => {
    expect(await measure(CATALOG, 100)).toBeLessThan(HEADER_VALUE_LIMIT_BYTES);
  });

  it('(d) realistic billing audience (billing.* only, jwtPermissions filter) + 100 branches', async () => {
    const billing = CATALOG.filter((p) => p.startsWith('billing.'));
    expect(await measure(billing, 100)).toBeLessThan(HEADER_VALUE_LIMIT_BYTES);
  });

  it('(e) billing.* only + 100 branches + name of 150 characters (max) stays under the limit', async () => {
    expect(
      await measure(
        CATALOG.filter((p) => p.startsWith('billing.')),
        100,
        'n'.repeat(150),
      ),
    ).toBeLessThan(HEADER_VALUE_LIMIT_BYTES);
  });

  // Hipotetis (tidak terjadi di produksi: jwtPermissions memfilter per service). Menandai bahwa
  // margin kasus (b) hanya ~50 B; nama 150 karakter melampaui batas bila permission TIDAK difilter.
  it.failing(
    '(f) UNFILTERED 62 permissions + 100 branches + 150-char name exceeds the limit',
    async () => {
      expect(await measure(perms(62), 100, 'n'.repeat(150))).toBeLessThan(HEADER_VALUE_LIMIT_BYTES);
    },
  );
});
