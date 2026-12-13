import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditService } from '../../audit/services/audit.service';
import { BranchStatus } from '../../branch/enums/branch-status.enum';
import { BranchService } from '../../branch/services/branch.service';
import { BranchAccessType } from '../../user/enums/branch-access-type.enum';
import { TenantUserStatus } from '../../user/enums/tenant-user-status.enum';
import { TenantUserRepository } from '../../user/repositories/tenant-user.repository';
import { UserBranchRepository } from '../../user/repositories/user-branch.repository';
import { SessionContextRepository } from '../repositories/session-context.repository';
import { ActiveContext, ActiveContextService } from './active-context.service';

/** Switching the active branch of one session (Dynamic RBAC BR-AB-05). */
@Injectable()
export class ActiveBranchService {
  private readonly logger = new Logger(ActiveBranchService.name);

  constructor(
    private readonly tenantUserRepository: TenantUserRepository,
    private readonly userBranchRepository: UserBranchRepository,
    private readonly branchService: BranchService,
    private readonly sessionContextRepository: SessionContextRepository,
    private readonly activeContextService: ActiveContextService,
    private readonly auditService: AuditService,
  ) {}

  /** Other tenant -> 404, outside the user's scope -> 403, inactive -> 422. */
  async switch(
    userId: string,
    sessionId: string,
    branchId: string,
    requestId: string | null,
  ): Promise<ActiveContext> {
    const membership = await this.tenantUserRepository.findByUser(userId);
    const [branch] = await this.branchService.findByIdsWithDeleted([branchId]);
    if (
      !membership ||
      membership.status !== TenantUserStatus.Active ||
      !branch ||
      branch.deletedAt ||
      branch.tenantId !== membership.tenantId
    ) {
      throw new NotFoundException(`Branch ${branchId} not found`);
    }
    const inScope =
      membership.branchAccessType === BranchAccessType.All ||
      (await this.userBranchRepository.findByUser(userId)).some((row) => row.branchId === branchId);
    if (!inScope) {
      throw new ForbiddenException('Cabang di luar akses Anda');
    }
    if (branch.status !== BranchStatus.Active) {
      throw new UnprocessableEntityException('Cabang tidak aktif');
    }

    const before = await this.sessionContextRepository.findActiveBranchId(sessionId);
    await this.sessionContextRepository.setActiveBranch(sessionId, branchId);
    // BR-AU-02 exception: the switch stands even when its audit row cannot be written.
    try {
      await this.auditService.record({
        tenantId: membership.tenantId,
        actorUserId: userId,
        action: 'ACTIVE_BRANCH_SWITCHED',
        entityType: 'SESSION',
        entityId: sessionId,
        before: { branchId: before },
        after: { branchId },
        requestId,
      });
    } catch (error) {
      this.logger.error(
        `Audit of active-branch switch failed (session ${sessionId})`,
        error instanceof Error ? error.stack : undefined,
      );
    }
    return this.activeContextService.resolve(userId, sessionId);
  }
}
