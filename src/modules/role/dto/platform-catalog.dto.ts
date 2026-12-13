import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { IsUuidLike } from '../../../shared/validators/is-uuid-like.decorator';
import { MenuAudience } from '../enums/menu-audience.enum';

/** BR-MN-04 */
export const MENU_CODE_PATTERN = /^[a-z][a-z0-9_]{1,49}$/;
/** BR-PM-02 */
export const PERMISSION_CODE_PATTERN =
  /^(identity|inventory|billing|clinical)\.[a-z][a-z_]*\.[a-z][a-z_]*$/;

export class UpdateMenuDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsUuidLike()
  parentId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Matches(/^\//, { message: 'routePath harus diawali "/"' })
  routePath?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  icon?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class CreateMenuDto extends UpdateMenuDto {
  @Matches(MENU_CODE_PATTERN, { message: 'Kode menu: huruf kecil, angka, garis bawah (2-50)' })
  code!: string;

  @IsEnum(MenuAudience)
  audience!: MenuAudience;
}

export class UpdatePermissionDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(255)
  description!: string;

  @IsUuidLike()
  menuId!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class CreatePermissionDto extends UpdatePermissionDto {
  @Matches(PERMISSION_CODE_PATTERN, {
    message:
      'Kode permission: <service>.<objek>.<aksi>, service identity/inventory/billing/clinical',
  })
  code!: string;
}

export class ActiveFlagDto {
  @IsBoolean()
  isActive!: boolean;
}
