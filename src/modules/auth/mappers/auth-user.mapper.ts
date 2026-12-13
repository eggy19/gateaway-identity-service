import { UserEntity } from '../../../shared/auth/entities/user.entity';
import type { ActiveContext } from '../../role/services/active-context.service';
import type { UserMenu } from '../../role/utils/menu-tree';
import { UserMapper } from '../../user/mappers/user.mapper';
import { AuthUserResponseDto } from '../dto/auth-user-response.dto';

/** Single mapper for login and `/auth/me` (BR-FE-01): old user fields + resolver output. */
export class AuthUserMapper {
  static toResponse(
    entity: UserEntity,
    active: ActiveContext,
    menus: UserMenu[],
  ): AuthUserResponseDto {
    return {
      ...UserMapper.toResponse(
        entity,
        active.effectiveBranches.map((branch) => branch.id),
      ),
      context: active.context,
      roles: active.roles,
      permissions: active.permissions,
      branches: active.branches,
      role: active.role,
      effectiveBranches: active.effectiveBranches,
      menus,
    };
  }
}
