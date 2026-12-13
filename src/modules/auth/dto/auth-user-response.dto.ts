import { IsUuidLike } from '../../../shared/validators/is-uuid-like.decorator';
import { UserResponseDto } from '../../user/dto/user-response.dto';
import type {
  ActiveContextInfo,
  BranchRef,
  TenantRoleInfo,
  UserBranchInfo,
} from '../../role/services/active-context.service';
import type { UserMenu } from '../../role/utils/menu-tree';

/** Response `data` of `POST /auth/login` and `GET /auth/me` (BR-FE-01, Dynamic RBAC §8.1.6). */
export class AuthUserResponseDto extends UserResponseDto {
  context!: ActiveContextInfo | null;
  roles!: string[];
  permissions!: string[];
  /** Old shape, kept until FE phase 2. */
  branches!: UserBranchInfo[];
  role!: TenantRoleInfo | null;
  effectiveBranches!: BranchRef[];
  menus!: UserMenu[];
}

export class AuthBranchesResponseDto {
  branches!: Array<BranchRef & { isActive: boolean }>;
  activeBranchId!: string | null;
}

export class SwitchActiveBranchDto {
  @IsUuidLike()
  branchId!: string;
}
