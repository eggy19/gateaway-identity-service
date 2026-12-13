import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Active branch of one login session (Dynamic RBAC spec §7.7, BR-AB-01). Technical per-session
 * row: FK to Better Auth `session` ON DELETE CASCADE, no soft delete. Switch history is in the
 * tenant audit log.
 */
@Entity('session_context')
export class SessionContextEntity {
  @PrimaryColumn({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @Column({ name: 'active_branch_id', type: 'uuid', nullable: true })
  activeBranchId!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
