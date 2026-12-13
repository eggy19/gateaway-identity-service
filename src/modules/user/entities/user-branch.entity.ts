import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { BranchEntity } from '../../branch/entities/branch.entity';

/**
 * Permanent branch scope of a `SINGLE_BRANCH` / `MULTIPLE_BRANCH` member (Dynamic RBAC spec §7.6).
 * `ALL_BRANCHES` members have no live rows. The partial unique `uq_user_branch_user_branch`
 * (`user_id, branch_id WHERE deleted_at IS NULL`) and the composite FK
 * `(branch_id, tenant_id) -> branch(id, tenant_id)` live in the migration only.
 */
@Entity('user_branch')
export class UserBranchEntity extends BaseEntity {
  @Index('idx_user_branch_user_id')
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Index('idx_user_branch_branch_id')
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId!: string;

  @ManyToOne(() => BranchEntity)
  @JoinColumn({ name: 'branch_id' })
  branch!: BranchEntity;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  /** Deprecated: the active branch lives in the session (BR-AB-01). Kept for history only. */
  @Column({ name: 'is_primary', type: 'boolean', default: false })
  isPrimary!: boolean;
}
