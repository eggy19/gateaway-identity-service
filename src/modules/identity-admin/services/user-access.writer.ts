import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { UserRoleRepository } from '../../role/repositories/user-role.repository';
import { UserAccessDto } from '../../user/dto/create-user.dto';
import { BranchAccessType } from '../../user/enums/branch-access-type.enum';
import { TenantUserRepository } from '../../user/repositories/tenant-user.repository';
import { UserBranchRepository } from '../../user/repositories/user-branch.repository';

export type UserAccessSnapshot = {
  roleId: string | null;
  roleCode: string | null;
  branchAccessType: string | null;
  branchIds: string[];
};

/** Row writes + audit snapshot of a user's access; always runs inside the caller's transaction. */
@Injectable()
export class UserAccessWriter {
  constructor(
    private readonly tenantUserRepository: TenantUserRepository,
    private readonly userBranchRepository: UserBranchRepository,
    private readonly userRoleRepository: UserRoleRepository,
  ) {}

  /** Scope rows: removed ones soft-deleted, new ones inserted; ALL keeps none (BR-BR-03). */
  async writeScope(
    userId: string,
    tenantId: string,
    dto: UserAccessDto,
    actorId: string,
    manager: EntityManager,
  ): Promise<void> {
    const current = (await this.userBranchRepository.findByUser(userId, manager)).filter(
      (row) => row.tenantId === tenantId,
    );
    const wanted = new Set(dto.branchAccessType === BranchAccessType.All ? [] : dto.branchIds);
    await this.userBranchRepository.softDelete(
      current.filter((row) => !wanted.has(row.branchId)).map((row) => row.id),
      actorId,
      manager,
    );
    const existing = new Set(current.map((row) => row.branchId));
    for (const branchId of wanted) {
      if (existing.has(branchId)) continue;
      await this.userBranchRepository.save(
        this.userBranchRepository.create({
          userId,
          branchId,
          tenantId,
          isPrimary: false,
          createdBy: actorId,
          updatedBy: actorId,
        }),
        manager,
      );
    }
  }

  async writeRole(
    userId: string,
    tenantId: string,
    roleId: string,
    actorId: string,
    manager: EntityManager,
  ): Promise<void> {
    await this.userRoleRepository.save(
      this.userRoleRepository.create({
        userId,
        roleId,
        tenantId,
        branchId: null,
        createdBy: actorId,
        updatedBy: actorId,
      }),
      manager,
    );
  }

  async snapshot(
    userId: string,
    tenantId: string,
    manager: EntityManager,
  ): Promise<UserAccessSnapshot> {
    const [membership, assignment, rows] = await Promise.all([
      this.tenantUserRepository.findByUser(userId, manager),
      this.userRoleRepository.findLiveTenantAssignment(userId, tenantId, manager),
      this.userBranchRepository.findByUser(userId, manager),
    ]);
    return {
      roleId: assignment?.role.id ?? null,
      roleCode: assignment?.role.code ?? null,
      branchAccessType: membership?.branchAccessType ?? null,
      branchIds: rows
        .filter((row) => row.tenantId === tenantId)
        .map((row) => row.branchId)
        .sort(),
    };
  }
}
