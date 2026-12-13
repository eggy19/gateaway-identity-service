import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { BranchAccessType } from '../enums/branch-access-type.enum';
import { TenantUserStatus } from '../enums/tenant-user-status.enum';

/**
 * Tenant membership of a user (Dynamic RBAC spec §7.4, BR-BR-01). One live row per user (MVP:
 * one tenant per user, partial unique `uq_tenant_user_user` in the migration).
 */
@Entity('tenant_user')
export class TenantUserEntity extends BaseEntity {
  @Index('idx_tenant_user_tenant_id')
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'branch_access_type', type: 'varchar', length: 20 })
  branchAccessType!: BranchAccessType;

  @Column({ name: 'status', type: 'varchar', length: 20, default: TenantUserStatus.Active })
  status!: TenantUserStatus;
}
