import {
  ArrayUnique,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsUuidLike } from '../../../shared/validators/is-uuid-like.decorator';
import { RoleStatus } from '../enums/role-status.enum';

/** Tenant role body (POST/PUT /roles): the permission list is a full replacement. */
export class RoleWriteDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string | null;

  @IsArray()
  @ArrayUnique()
  @IsUuidLike({ each: true })
  permissionIds!: string[];
}

export class UpdateTemplateDto extends RoleWriteDto {}

export class CreateTemplateDto extends RoleWriteDto {
  @Matches(/^[A-Z][A-Z0-9_]{1,49}$/, { message: 'Kode template: huruf besar, angka, garis bawah' })
  code!: string;
}

export class RoleStatusDto {
  @IsEnum(RoleStatus)
  status!: RoleStatus;
}
