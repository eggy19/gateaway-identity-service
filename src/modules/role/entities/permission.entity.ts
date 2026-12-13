import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * Global permission catalog owned by the CISO (Dynamic RBAC spec §7.2). `code` follows
 * `<service>.<resource>.<action>` and never changes (BR-PM-02); retired permissions are
 * deactivated, never deleted (BR-PM-03). Each permission belongs to one page menu (BR-PM-01).
 */
@Entity('permission')
@Index('uq_permission_code', ['code'], { unique: true, where: '"deleted_at" IS NULL' })
export class PermissionEntity extends BaseEntity {
  @Column({ name: 'code', type: 'varchar', length: 100 })
  code!: string;

  @Index('idx_permission_service')
  @Column({ name: 'service', type: 'varchar', length: 30 })
  service!: string;

  @Column({ name: 'resource', type: 'varchar', length: 50 })
  resource!: string;

  @Column({ name: 'action', type: 'varchar', length: 30 })
  action!: string;

  @Column({ name: 'description', type: 'varchar', length: 255 })
  description!: string;

  /** `true` = may only be held by roles with scope PLATFORM. */
  @Column({ name: 'is_platform', type: 'boolean', default: false })
  isPlatform!: boolean;

  @Index('idx_permission_menu_id')
  @Column({ name: 'menu_id', type: 'uuid' })
  menuId!: string;

  /** Short label in the role matrix, e.g. "Lihat", "Setujui". */
  @Column({ name: 'name', type: 'varchar', length: 100 })
  name!: string;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;
}
