import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { MenuAudience } from '../enums/menu-audience.enum';

/**
 * CISO-managed application menu (Dynamic RBAC spec §7.1). A menu with `routePath` is a page that
 * owns permissions and has no children; a menu without one only groups children (BR-MN-02).
 * Depth <= 3 is enforced by the service (BR-MN-01).
 */
@Entity('platform_menu')
@Index('uq_platform_menu_code', ['code'], { unique: true, where: '"deleted_at" IS NULL' })
@Index('idx_platform_menu_parent_sort', ['parentId', 'sortOrder'])
export class PlatformMenuEntity extends BaseEntity {
  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId!: string | null;

  @Column({ name: 'code', type: 'varchar', length: 50 })
  code!: string;

  @Column({ name: 'name', type: 'varchar', length: 100 })
  name!: string;

  @Column({ name: 'audience', type: 'varchar', length: 20 })
  audience!: MenuAudience;

  @Column({ name: 'route_path', type: 'varchar', length: 200, nullable: true })
  routePath!: string | null;

  @Column({ name: 'icon', type: 'varchar', length: 50, nullable: true })
  icon!: string | null;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;
}
