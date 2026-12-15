import { Injectable } from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { buildPaginated, PaginatedResult } from '../../../shared/responses/paginated';
import { BranchService } from '../../branch/services/branch.service';
import { AccessPolicyService } from '../../role/services/access-policy.service';
import { TenantService } from '../../tenant/services/tenant.service';
import { UserService } from '../../user/services/user.service';
import { LoginHistoryQueryDto } from '../dto/login-history-query.dto';
import { LoginHistoryResponseDto } from '../dto/login-history-response.dto';
import { LoginHistoryMapper } from '../mappers/login-history.mapper';
import {
  LoginHistoryFilters,
  LoginHistoryRepository,
} from '../repositories/login-history.repository';

/** Read side of the login audit for the admin screen (filter + paginate + enrich names). */
@Injectable()
export class LoginHistoryService {
  constructor(
    private readonly loginHistoryRepository: LoginHistoryRepository,
    private readonly userService: UserService,
    private readonly tenantService: TenantService,
    private readonly branchService: BranchService,
    private readonly policy: AccessPolicyService,
  ) {}

  async search(
    query: LoginHistoryQueryDto,
    actor: ActorScope,
  ): Promise<PaginatedResult<LoginHistoryResponseDto>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    // Non-platform actors only see their own tenant; a `tenantId` filter is ignored (BR-D1C-02).
    // Without an active tenant a non-platform actor sees nothing.
    if (!actor.isPlatform && !actor.tenantId) {
      return buildPaginated([], 0, page, limit);
    }
    // BR-BR-10: SINGLE/MULTIPLE actors see only users in their branch range (null = unrestricted).
    const userIds = (await this.policy.findViewableUserIds(actor)) ?? undefined;
    if (userIds?.length === 0) {
      return buildPaginated([], 0, page, limit);
    }

    const [entities, total] = await this.loginHistoryRepository.search(
      { ...this.buildFilters(query, actor), userIds },
      page,
      limit,
    );

    const rowUserIds = [
      ...new Set(entities.map((entity) => entity.userId).filter((id): id is string => !!id)),
    ];
    const [users, tenants, branches] = await Promise.all([
      this.userService.findByIds(rowUserIds),
      this.tenantService.findAll(),
      this.branchService.findAll(),
    ]);

    const items = LoginHistoryMapper.toResponseList(entities, {
      userById: new Map(users.map((user) => [user.id, user])),
      tenantById: new Map(tenants.map((tenant) => [tenant.id, tenant])),
      branchById: new Map(branches.map((branch) => [branch.id, branch])),
    });
    return buildPaginated(items, total, page, limit);
  }

  private buildFilters(query: LoginHistoryQueryDto, actor: ActorScope): LoginHistoryFilters {
    return {
      userId: query.userId,
      tenantId: actor.isPlatform ? query.tenantId : (actor.tenantId ?? undefined),
      branchId: query.branchId,
      loginResult: query.loginResult,
      dateFrom: query.dateFrom ? new Date(query.dateFrom) : undefined,
      dateTo: query.dateTo ? this.toEndOfDay(query.dateTo) : undefined,
    };
  }

  /** A date-only upper bound is inclusive: "2026-07-07" means end of that day. */
  private toEndOfDay(value: string): Date {
    const date = new Date(value);
    if (value.length === 10) {
      date.setHours(23, 59, 59, 999);
    }
    return date;
  }
}
