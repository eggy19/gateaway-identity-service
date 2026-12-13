import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { RoleEntity } from './role.entity';

/**
 * Role assignment of a user (Dynamic RBAC spec §7.5).
 * - TENANT role: `tenantId` required, `branchId` NULL (roles are tenant-wide, BR-RL-01).
 * - PLATFORM role: `tenantId` NULL.
 * - `branchId` is only set on historical (soft-deleted) per-branch rows; CHECK `chk_user_role_no_branch`
 *   allows it only on deleted rows.
 * - Rows are never updated: change role = soft delete + new row.
 *
 * Migration-only objects: partial unique `uq_user_role_user_tenant` (one live tenant role per user,
 * AS-3), composite FK `fk_user_role_role_tenant (role_id, tenant_id) -> role(id, tenant_id)`.
 */
@Entity('user_role')
@Index('idx_user_role_user_branch', ['userId', 'branchId'])
@Index('idx_user_role_role_tenant', ['roleId', 'tenantId'], { where: '"deleted_at" IS NULL' })
export class UserRoleEntity extends BaseEntity {
  /** References the Better Auth `user` table (UUID). */
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'role_id', type: 'uuid' })
  roleId!: string;

  @ManyToOne(() => RoleEntity)
  @JoinColumn({ name: 'role_id' })
  role!: RoleEntity;

  @Index('idx_user_role_tenant_id')
  @Column({ name: 'tenant_id', type: 'uuid', nullable: true })
  tenantId!: string | null;

  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId!: string | null;
}
