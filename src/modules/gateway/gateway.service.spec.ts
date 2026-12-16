import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import type { ActiveContext, ActiveContextStatus } from '../role/services/active-context.service';
import { BranchAccessType } from '../user/enums/branch-access-type.enum';
import { GATEWAY_ROUTES } from './gateway-routes.config';
import { BLOCKED_REQUEST_HEADERS, GatewayService } from './gateway.service';

const user = { id: 'user-1', name: 'Siti NamaUjiZx91' } as never;

function activeCtx(over: Partial<ActiveContext> = {}, status: ActiveContextStatus = 'active') {
  const ctx: ActiveContext = {
    context: {
      tenantId: 't1',
      tenantName: 'T',
      tenantCode: 'T1',
      branchId: 'b1',
      branchName: 'B',
      branchCode: 'B1',
      branchAccessType: BranchAccessType.Single,
      activeBranch: { id: 'b1', code: 'B1', name: 'B' },
      needsBranchSelection: false,
      status,
    },
    roles: ['OWNER', 'SUPER_ADMIN'],
    platformRoles: ['SUPER_ADMIN'],
    permissions: [
      'billing.sale.create',
      'clinical.patient.read',
      'identity.user.read',
      'inventory.dispensing.create',
      'inventory.item.read',
      'notification.template.read',
    ],
    branches: [],
    role: { id: 'r1', code: 'OWNER', name: 'Pemilik' },
    effectiveBranches: [{ id: 'b1', code: 'B1', name: 'B' }],
    ...over,
  };
  return ctx;
}
const session = { id: 'sess-1' } as never;

function setup(
  response: { status: number; data: unknown } | Error = {
    status: 200,
    data: { secret: 'BODY-DATA' },
  },
  ctx: ActiveContext = activeCtx(),
  branchIdsClaimAudiences?: string[],
) {
  const request = jest.fn<Promise<unknown>, [{ url: string; headers: Record<string, string> }]>();
  if (response instanceof Error) request.mockRejectedValue(response);
  else request.mockResolvedValue(response);
  const sign = jest.fn().mockResolvedValue('jwt-token');
  const findPrimary = jest.fn().mockResolvedValue(ctx);
  const services = Object.fromEntries(
    Object.keys(GATEWAY_ROUTES).map((key) => [key, `http://${key}:3001`]),
  );
  services.inventory = 'http://inv:3001';
  const config = {
    getOrThrow: () => ({ services, branchIdsClaimAudiences }),
  };
  const service = new GatewayService(
    { axiosRef: { request } } as never,
    { sign } as never,
    { resolve: findPrimary } as never,
    config as never,
  );
  return { service, request, sign, findPrimary };
}

const makeReq = (url: string, headers: Record<string, string> = {}, method = 'GET') =>
  ({ method, originalUrl: url, url, headers, body: undefined, requestId: 'rid-1' }) as never;

describe('GatewayService', () => {
  let warn: jest.SpyInstance<void, [message: unknown, ...optionalParams: unknown[]]>;
  let debug: jest.SpyInstance<void, [message: unknown, ...optionalParams: unknown[]]>;
  let error: jest.SpyInstance<void, [message: unknown, ...optionalParams: unknown[]]>;
  let log: jest.SpyInstance<void, [message: unknown, ...optionalParams: unknown[]]>;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  describe('M1 logging', () => {
    it('BR-M1-01/02/03/06: one line, no body, no query, no headers', async () => {
      const { service } = setup();
      await service.forward(
        makeReq('/api/v1/inventory/inventory/stock-summary?search=Paracetamol', {
          authorization: 'Bearer SECRET',
          cookie: 'sid=SECRET',
        }),
        user,
        session,
        'inventory',
      );
      const all = [...debug.mock.calls, ...log.mock.calls, ...warn.mock.calls, ...error.mock.calls];
      expect(all).toHaveLength(1);
      const line = all[0][0];
      expect(line).toContain('service=inventory');
      expect(line).toContain('method=GET');
      expect(line).toContain('path=/api/v1/inventory/inventory/stock-summary ');
      expect(line).toContain('status=200');
      expect(line).toContain('durationMs=');
      expect(line).toContain('requestId=rid-1');
      expect(line).toContain('userId=user-1');
      expect(line).toContain('tenantId=t1');
      for (const bad of ['Paracetamol', 'BODY-DATA', 'SECRET', 'jwt-token', '?']) {
        expect(line).not.toContain(bad);
      }
    });

    it('BR-M1-04: 2xx/4xx logged at debug', async () => {
      const { service } = setup({ status: 404, data: {} });
      await service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory');
      expect(debug).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
    });

    it('BR-M1-04: downstream 5xx logged at warn', async () => {
      const { service } = setup({ status: 500, data: { msg: 'BODY-DATA' } });
      await service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).not.toContain('BODY-DATA');
    });

    it('BR-M1-04: downstream unreachable -> 503 and error log', async () => {
      const axiosErr = Object.assign(new Error('ECONNREFUSED'), { isAxiosError: true });
      const { service } = setup(axiosErr);
      await expect(
        service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory'),
      ).rejects.toMatchObject({ status: 503 });
      expect(error).toHaveBeenCalledTimes(1);
    });
  });

  describe('T-16b claims and active context', () => {
    type Claims = {
      name: string;
      roles: string[];
      permissions: string[];
      tenantId: string;
      branchId: string;
    };
    const claimsOf = (sign: jest.Mock): Claims =>
      (sign.mock.calls as Array<[Claims, string]>)[0][0];

    it.each(Object.keys(GATEWAY_ROUTES))(
      'AC-D1B-14: audience of %s gets only permissions prefixed with its route key',
      async (key) => {
        const { service, sign } = setup(undefined, activeCtx());
        await service.forward(makeReq(`/api/v1/${key}/x`), user, session, key);
        expect((sign.mock.calls as Array<[Claims, string]>)[0][1]).toBe(
          GATEWAY_ROUTES[key].audience,
        );
        const { permissions } = claimsOf(sign);
        expect(permissions.length).toBeGreaterThan(0);
        for (const p of permissions) expect(p.startsWith(`${key}.`)).toBe(true);
      },
    );

    it('AC-D1B-05/13: roles exclude PLATFORM roles; identity.* never in JWT', async () => {
      const { service, sign } = setup();
      await service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory');
      const claims = claimsOf(sign);
      expect(claims.roles).toEqual(['OWNER']);
      expect(claims.permissions).toEqual(['inventory.dispensing.create', 'inventory.item.read']);
      expect(claims.tenantId).toBe('t1');
      expect(claims.branchId).toBe('b1');
      expect(claims.name).toBe('Siti NamaUjiZx91');
    });

    it('BR-D1B-07: user without roles still proxied with empty roles/permissions', async () => {
      const { service, sign, request } = setup(
        undefined,
        activeCtx({ roles: [], platformRoles: [], permissions: [] }),
      );
      await service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory');
      expect(request).toHaveBeenCalledTimes(1);
      expect(claimsOf(sign)).toMatchObject({ roles: [], permissions: [] });
    });

    it('AC-D1B-14: unknown service -> 404 and no JWT, no resolver call', async () => {
      const { service, sign, findPrimary } = setup();
      await expect(
        service.forward(makeReq('/api/v1/unknown/x'), user, session, 'unknown'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(sign).not.toHaveBeenCalled();
      expect(findPrimary).not.toHaveBeenCalled();
    });

    it.each(['tenant_inactive', 'branch_inactive'] as const)(
      'AC-D1B-06: %s -> 403, not forwarded, no JWT',
      async (status) => {
        const { service, sign, request } = setup(undefined, activeCtx({}, status));
        await expect(
          service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory'),
        ).rejects.toMatchObject({
          status: 403,
          message: 'Tenant atau cabang tidak aktif',
        });
        expect(sign).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
      },
    );

    it('no branch assignment -> 403', async () => {
      const { service, sign } = setup(undefined, activeCtx({ context: null }));
      await expect(
        service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory'),
      ).rejects.toMatchObject({ status: 403 });
      expect(sign).not.toHaveBeenCalled();
    });

    it('AC-AB-02: several branches and none chosen -> 409 ACTIVE_BRANCH_REQUIRED, not forwarded', async () => {
      const base = activeCtx();
      const ctx = activeCtx({
        context: {
          ...base.context!,
          branchId: null,
          branchName: null,
          branchCode: null,
          activeBranch: null,
          needsBranchSelection: true,
        },
      });
      const { service, sign, request, findPrimary } = setup(undefined, ctx);
      await expect(
        service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory'),
      ).rejects.toMatchObject({ status: 409, name: 'ACTIVE_BRANCH_REQUIRED' });
      expect(findPrimary).toHaveBeenCalledWith('user-1', 'sess-1');
      expect(sign).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    });

    it('AC-D1B-15: user name never appears in any log line (200, 403 downstream, 503)', async () => {
      await setup().service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory');
      await setup({ status: 403, data: {} }).service.forward(
        makeReq('/api/v1/inventory/x'),
        user,
        session,
        'inventory',
      );
      const axiosErr = Object.assign(new Error('down'), { isAxiosError: true });
      await expect(
        setup(axiosErr).service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory'),
      ).rejects.toMatchObject({ status: 503 });
      const all = [...debug.mock.calls, ...log.mock.calls, ...warn.mock.calls, ...error.mock.calls];
      expect(all.length).toBeGreaterThan(0);
      for (const call of all) {
        const text = call.map(String).join(' ');
        expect(text).not.toContain('NamaUjiZx91');
        expect(text).not.toContain('Siti');
      }
    });
  });

  describe('BL-07 billing route (AC-BL-05, F16/F20, BR-IN-01)', () => {
    const kasirCtx = () =>
      activeCtx({
        roles: ['KASIR'],
        platformRoles: [],
        permissions: [
          'billing.sale.create',
          'billing.sale.read',
          'billing.shift.close',
          'billing.shift.open',
          'billing.shift.read',
          'identity.user.read',
          'inventory.pos_item.read',
        ],
      });

    it('forwards /api/v1/billing/* to BILLING_SERVICE_URL with aud=billing-service', async () => {
      const { service, request, sign } = setup(undefined, kasirCtx());
      await service.forward(
        makeReq('/api/v1/billing/sales?page=1', {}, 'POST'),
        user,
        session,
        'billing',
      );
      expect(request.mock.calls[0][0].url).toBe('http://billing:3001/billing/sales?page=1');
      expect((sign.mock.calls as Array<[unknown, string]>)[0][1]).toBe('billing-service');
    });

    it('KASIR JWT carries exactly the 5 billing.* codes (no inventory.*, no identity.*)', async () => {
      const { service, sign } = setup(undefined, kasirCtx());
      await service.forward(makeReq('/api/v1/billing/shifts'), user, session, 'billing');
      const claims = (
        sign.mock.calls as Array<[{ roles: string[]; permissions: string[] }, string]>
      )[0][0];
      expect(claims.roles).toEqual(['KASIR']);
      expect(claims.permissions).toEqual([
        'billing.sale.create',
        'billing.sale.read',
        'billing.shift.close',
        'billing.shift.open',
        'billing.shift.read',
      ]);
    });

    it.each([
      '/api/v1/billing/internal/sales',
      '/api/v1/billing/Internal/sales',
      '/api/v1/billing/%69nternal/sales',
      '/api/v1/billing/sales%2Finternal/x',
    ])('BR-IN-01: %s from client -> 404, not forwarded, no JWT', async (url) => {
      const { service, request, sign, findPrimary } = setup(undefined, kasirCtx());
      await expect(
        service.forward(makeReq(url, {}, 'POST'), user, session, 'billing'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(request).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
      expect(findPrimary).not.toHaveBeenCalled();
    });

    it('KB-16: proxy sets no axios timeout (checkout may take up to 45s)', async () => {
      const { service, request } = setup(undefined, kasirCtx());
      await service.forward(makeReq('/api/v1/billing/sales', {}, 'POST'), user, session, 'billing');
      expect(request.mock.calls[0][0]).not.toHaveProperty('timeout');
    });

    it('BILLING_SERVICE_URL unset -> 503, no JWT, not forwarded', async () => {
      const request = jest.fn();
      const sign = jest.fn();
      const service = new GatewayService(
        { axiosRef: { request } } as never,
        { sign } as never,
        { resolve: jest.fn() } as never,
        { getOrThrow: () => ({ services: { billing: undefined } }) } as never,
      );
      await expect(
        service.forward(makeReq('/api/v1/billing/sales'), user, session, 'billing'),
      ).rejects.toMatchObject({ status: 503 });
      expect(sign).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe('GW-V2 claim branchIds (BR-JB-01..07, AC-JB-01..06)', () => {
    type Sent = Record<string, unknown>;
    const sentClaims = (sign: jest.Mock): Sent => (sign.mock.calls as Array<[Sent, string]>)[0][0];
    const refs = (codes: string[]) => codes.map((c) => ({ id: `id-${c}`, code: c, name: c }));
    const billing = ['billing-service'];

    it.each([
      ['SINGLE', ['SMT']],
      ['MULTIPLE', ['JDA', 'SMT']],
      ['ALL', ['JDA', 'SMT', 'UJR']],
    ])('%s: branchIds = effective branches in resolver order (billing)', async (_t, codes) => {
      const ctx = activeCtx({ effectiveBranches: refs(codes) });
      const { service, sign } = setup(undefined, ctx, billing);
      await service.forward(makeReq('/api/v1/billing/x'), user, session, 'billing');
      expect(sentClaims(sign).branchIds).toEqual(codes.map((c) => `id-${c}`));
    });

    it('audience not listed (inventory) -> no branchIds claim', async () => {
      const { service, sign } = setup(undefined, activeCtx(), billing);
      await service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory');
      expect(sentClaims(sign)).not.toHaveProperty('branchIds');
    });

    it.each([[undefined], [[]], [['foo-service']]])(
      'AC-JB-06: env %j -> billing gets no branchIds, no error',
      async (env) => {
        const { service, sign } = setup(undefined, activeCtx(), env as string[] | undefined);
        await service.forward(makeReq('/api/v1/billing/x'), user, session, 'billing');
        expect(sentClaims(sign)).not.toHaveProperty('branchIds');
      },
    );

    it('other claims are identical with and without the claim', async () => {
      const a = setup(undefined, activeCtx(), billing);
      const b = setup(undefined, activeCtx());
      await a.service.forward(makeReq('/api/v1/billing/x'), user, session, 'billing');
      await b.service.forward(makeReq('/api/v1/billing/x'), user, session, 'billing');
      const { branchIds: _omit, ...withClaim } = sentClaims(a.sign);
      expect(withClaim).toEqual(sentClaims(b.sign));
    });

    it('AC-JB-05: 100 branches + 150-char multibyte name -> header < 8 KB (approx. JWT size)', async () => {
      const codes = Array.from({ length: 100 }, (_, i) => `C${String(i).padStart(3, '0')}`);
      const uuid = (c: string) => `${c}`.padEnd(8, '0') + '-0000-4000-8000-000000000000';
      const ctx = activeCtx({
        effectiveBranches: codes.map((c) => ({ id: uuid(c), code: c, name: c })),
      });
      const longName = { id: 'user-1', name: 'é€'.repeat(75) } as never;
      const { service, sign } = setup(undefined, ctx, billing);
      await service.forward(makeReq('/api/v1/billing/x'), longName, session, 'billing');
      const payload = {
        ...sentClaims(sign),
        sub: '00000000-0000-4000-8000-000000000000',
        iss: 'gateway-identity-service',
        aud: 'billing-service',
        iat: 1800000000,
        exp: 1800000300,
      };
      const header = Buffer.from('{"alg":"EdDSA","kid":"gateway-key-v1"}').toString('base64url');
      const size =
        header.length + Buffer.from(JSON.stringify(payload)).toString('base64url').length + 90;
      expect(size).toBeLessThan(8 * 1024);
    });
  });

  describe('M2 path rejection', () => {
    it.each([
      '/api/v1/inventory/internal/inventory/stock/check?item_id=1',
      '/api/v1/inventory/Internal/x',
      '/api/v1/inventory/%69nternal/x',
      '/api/v1/inventory/master/internal',
      '/api/v1/inventory/master%2Finternal/x',
    ])('BR-M2-03: %s -> 404, not forwarded, no JWT, warn', async (url) => {
      const { service, request, sign, findPrimary } = setup();
      await expect(
        service.forward(makeReq(url), user, session, 'inventory'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(request).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
      expect(findPrimary).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).not.toContain('item_id');
    });

    it.each([
      '/api/v1/inventory/master/items/../../internal/inventory/stock/check',
      '/api/v1/inventory/master/./items',
      '/api/v1/inventory/master/%2e%2e/x',
      '/api/v1/inventory/master/%2E/x',
      '/api/v1/inventory/master/%ZZ/x',
    ])('BR-M2-02: %s -> 400, not forwarded', async (url) => {
      const { service, request, sign } = setup();
      await expect(
        service.forward(makeReq(url), user, session, 'inventory'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(request).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
    });

    it.each([
      '/api/v1/inventory/master%5Cinternal/x',
      '/api/v1/inventory/master%5cinternal/x',
      '/api/v1/inventory/master\\internal/x',
      '/api/v1/inventory/%2Finternal/x',
      '/api/v1/inventory/master%2finternal',
      '/api/v1/inventory/master%2FINTERNAL/x',
    ])('Zoro: %s -> 404 (backslash / %2F producing internal segment)', async (url) => {
      const { service, request, sign } = setup();
      await expect(
        service.forward(makeReq(url), user, session, 'inventory'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(request).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
    });

    it.each([
      '/api/v1/inventory/%2569nternal/x',
      '/api/v1/inventory/master/%252e%252e/x',
    ])('DF-03: double-encoded %s -> 400, not forwarded', async (url) => {
      const { service, request, sign } = setup();
      await expect(
        service.forward(makeReq(url), user, session, 'inventory'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(request).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
    });

    it.each([
      '/api/v1/inventory/master%5C..%5Cx',
      '/api/v1/inventory/master/..%2Fx',
      '/api/v1/inventory/master/%2e%2E%5Cx',
      '/api/v1/inventory/master/%E0%A4%A/x',
    ])('BR-M2-02: %s -> 400', async (url) => {
      const { service, request } = setup();
      await expect(
        service.forward(makeReq(url), user, session, 'inventory'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(request).not.toHaveBeenCalled();
    });

    it('BR-M2-03: internal only in query string is not blocked', async () => {
      const { service, request } = setup();
      await service.forward(
        makeReq('/api/v1/inventory/master/items?q=internal'),
        user,
        session,
        'inventory',
      );
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('AC-M2-06: normal path is forwarded unchanged (query kept for downstream)', async () => {
      const { service, request } = setup();
      const res = await service.forward(
        makeReq('/api/v1/inventory/master/items?page=1'),
        user,
        session,
        'inventory',
      );
      expect(res.status).toBe(200);
      expect(request.mock.calls[0][0].url).toBe('http://inv:3001/inventory/master/items?page=1');
    });
  });

  describe('G3 header denylist', () => {
    it('BR-M2-04/05: strips denied headers, overrides x-user-context, keeps others', async () => {
      const { service, request } = setup();
      await service.forward(
        makeReq(
          '/api/v1/inventory/master/categories',
          {
            Authorization: 'Bearer xyz',
            'Proxy-Authorization': 'x',
            Cookie: 'a=b',
            Host: 'evil',
            'X-Tenant-Id': 't-evil',
            'X-Branch-Id': 'b-evil',
            'X-User-Id': 'u-evil',
            'X-User-Context': 'palsu',
            Connection: 'keep-alive',
            'Keep-Alive': 'timeout=5',
            'Transfer-Encoding': 'chunked',
            Upgrade: 'websocket',
            TE: 'trailers',
            Trailer: 'x',
            'Content-Length': '999',
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Idempotency-Key': 'k1',
          },
          'POST',
        ),
        user,
        session,
        'inventory',
      );
      const sent = request.mock.calls[0][0].headers;
      const keys = Object.keys(sent).map((k) => k.toLowerCase());
      for (const denied of [
        'authorization',
        'proxy-authorization',
        'cookie',
        'host',
        'x-tenant-id',
        'x-branch-id',
        'x-user-id',
        'connection',
        'keep-alive',
        'transfer-encoding',
        'upgrade',
        'te',
        'trailer',
        'content-length',
      ]) {
        expect(keys).not.toContain(denied);
      }
      expect(sent['x-user-context']).toBe('jwt-token');
      expect(sent['x-request-id']).toBe('rid-1');
      expect(sent['Content-Type']).toBe('application/json');
      expect(sent['Accept']).toBe('application/json');
      expect(sent['Idempotency-Key']).toBe('k1');
    });

    it('KP-29: content-encoding and proxy-connection are stripped', async () => {
      const { service, request } = setup();
      await service.forward(
        makeReq(
          '/api/v1/inventory/master/categories',
          {
            'Content-Encoding': 'gzip',
            'Proxy-Connection': 'keep-alive',
            Accept: 'application/json',
          },
          'POST',
        ),
        user,
        session,
        'inventory',
      );
      const keys = Object.keys(request.mock.calls[0][0].headers).map((k) => k.toLowerCase());
      expect(keys).not.toContain('content-encoding');
      expect(keys).not.toContain('proxy-connection');
      expect(keys).toContain('accept');
    });

    it('KP-29: locks the full denylist so it cannot shrink unnoticed (BR-M2-04)', () => {
      expect([...BLOCKED_REQUEST_HEADERS].sort()).toEqual(
        [
          'authorization',
          'connection',
          'content-encoding',
          'content-length',
          'cookie',
          'host',
          'keep-alive',
          'proxy-authorization',
          'proxy-connection',
          'te',
          'trailer',
          'transfer-encoding',
          'upgrade',
          'x-branch-id',
          'x-tenant-id',
          'x-user-context',
          'x-user-id',
        ].sort(),
      );
    });

    it.each(['PUT', 'PATCH', 'DELETE', 'POST', 'GET'])(
      'Zoro: denylist (mixed-case names) stripped for %s',
      async (method) => {
        const { service, request } = setup();
        await service.forward(
          makeReq(
            '/api/v1/inventory/master/categories/1',
            {
              AUTHORIZATION: 'Bearer xyz',
              cOoKiE: 'a=b',
              hOsT: 'evil',
              'x-TENANT-id': 't-evil',
              'X-BRANCH-ID': 'b-evil',
              'x-user-ID': 'u-evil',
              'X-USER-CONTEXT': 'palsu',
              'CONTENT-LENGTH': '1',
              'Transfer-ENCODING': 'chunked',
              'Content-Type': 'application/json',
            },
            method,
          ),
          user,
          session,
          'inventory',
        );
        const cfg = request.mock.calls[0][0] as unknown as {
          method: string;
          headers: Record<string, string>;
        };
        expect(cfg.method).toBe(method);
        const keys = Object.keys(cfg.headers);
        for (const denied of [
          'authorization',
          'cookie',
          'host',
          'x-tenant-id',
          'x-branch-id',
          'x-user-id',
          'content-length',
          'transfer-encoding',
        ]) {
          expect(keys.map((k) => k.toLowerCase())).not.toContain(denied);
        }
        expect(keys.filter((k) => k.toLowerCase() === 'x-user-context')).toEqual([
          'x-user-context',
        ]);
        expect(cfg.headers['x-user-context']).toBe('jwt-token');
        expect(Object.values(cfg.headers)).not.toContain('palsu');
        expect(cfg.headers['Content-Type']).toBe('application/json');
      },
    );

    it('AC-M2-05: body forwarded is req.body; client content-length not forwarded', async () => {
      const { service, request } = setup();
      const body = { name: 'Paracetamol', qty: 3 };
      const req = {
        method: 'POST',
        originalUrl: '/api/v1/inventory/master/items',
        url: '/api/v1/inventory/master/items',
        headers: { 'content-length': '5', 'content-type': 'application/json' },
        body,
        requestId: 'rid-1',
      } as never;
      await service.forward(req, user, session, 'inventory');
      const cfg = request.mock.calls[0][0] as unknown as {
        data: unknown;
        headers: Record<string, string>;
      };
      expect(cfg.data).toBe(body);
      expect(Object.keys(cfg.headers).map((k) => k.toLowerCase())).not.toContain('content-length');
    });

    it('array-valued headers are joined; denylist still wins', async () => {
      const { service, request } = setup();
      const req = {
        method: 'GET',
        originalUrl: '/api/v1/inventory/x',
        url: '/api/v1/inventory/x',
        headers: { 'x-custom': ['a', 'b'], cookie: ['a=1', 'b=2'] },
        body: undefined,
        requestId: 'rid-1',
      } as never;
      await service.forward(req, user, session, 'inventory');
      const h = request.mock.calls[0][0].headers;
      expect(h['x-custom']).toBe('a, b');
      expect(h['cookie']).toBeUndefined();
    });
  });

  describe('M1 extra log leakage', () => {
    it('log lines contain no body/query/cookie/authorization (200, 5xx, 503, blocked)', async () => {
      const leak = ['BODYSECRET', 'QUERYSECRET', 'COOKIESECRET', 'AUTHSECRET', 'jwt-token'];
      const headers = { cookie: 'sid=COOKIESECRET', authorization: 'Bearer AUTHSECRET' };
      const mk = (url = '/api/v1/inventory/master/items?q=QUERYSECRET') =>
        ({
          method: 'POST',
          originalUrl: url,
          url,
          headers,
          body: { x: 'BODYSECRET' },
          requestId: 'rid-1',
        }) as never;

      await setup({ status: 200, data: {} }).service.forward(mk(), user, session, 'inventory');
      await setup({ status: 502, data: 'BODYSECRET' }).service.forward(
        mk(),
        user,
        session,
        'inventory',
      );
      const axiosErr = Object.assign(new Error('connect QUERYSECRET AUTHSECRET'), {
        isAxiosError: true,
      });
      await expect(
        setup(axiosErr).service.forward(mk(), user, session, 'inventory'),
      ).rejects.toMatchObject({ status: 503 });
      await expect(
        setup().service.forward(
          mk('/api/v1/inventory/internal/x?q=QUERYSECRET'),
          user,
          session,
          'inventory',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      const all = [...debug.mock.calls, ...log.mock.calls, ...warn.mock.calls, ...error.mock.calls];
      expect(all).toHaveLength(4);
      for (const call of all) {
        const text = call.map(String).join(' ');
        for (const bad of leak) expect(text).not.toContain(bad);
      }
    });

    it('503 message does not leak axios error detail', async () => {
      const axiosErr = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3001'), {
        isAxiosError: true,
      });
      const { service } = setup(axiosErr);
      await expect(
        service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory'),
      ).rejects.toThrow(/^Downstream service 'inventory' is unavailable$/);
    });

    it('non-axios error is rethrown, not converted to 503', async () => {
      const { service } = setup(new TypeError('boom'));
      await expect(
        service.forward(makeReq('/api/v1/inventory/x'), user, session, 'inventory'),
      ).rejects.toBeInstanceOf(TypeError);
    });
  });
});
