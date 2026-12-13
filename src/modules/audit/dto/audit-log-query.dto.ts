import { IsISO8601, IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../shared/dto/pagination-query.dto';
import { IsUuidLike } from '../../../shared/validators/is-uuid-like.decorator';

export class AuditLogQueryDto extends PaginationQueryDto {
  /** Platform only; ignored for tenant actors (BR-AU-03). */
  @IsOptional()
  @IsUuidLike()
  tenantId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  entityType?: string;

  @IsOptional()
  @IsUuidLike()
  entityId?: string;

  @IsOptional()
  @IsUuidLike()
  actorUserId?: string;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}
