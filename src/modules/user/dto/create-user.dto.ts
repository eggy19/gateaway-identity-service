import {
  ArrayUnique,
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsUuidLike } from '../../../shared/validators/is-uuid-like.decorator';
import { BranchAccessType } from '../enums/branch-access-type.enum';

/** Role + permanent branch scope of a tenant member (Dynamic RBAC §8.1.3, BR-BR-03). */
export class UserAccessDto {
  @IsUuidLike()
  roleId!: string;

  @IsEnum(BranchAccessType)
  branchAccessType!: BranchAccessType;

  @IsArray()
  @ArrayUnique()
  @IsUuidLike({ each: true })
  branchIds!: string[];
}

/** `POST /users`: user + membership + role + scope in one go. */
export class CreateUserDto extends UserAccessDto {
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name!: string;

  /** Platform accounts only; tenant actors always create in their own tenant. */
  @IsOptional()
  @IsUuidLike()
  tenantId?: string;
}
