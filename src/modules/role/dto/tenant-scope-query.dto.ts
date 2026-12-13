import { IsOptional } from 'class-validator';
import { IsUuidLike } from '../../../shared/validators/is-uuid-like.decorator';

/** `?tenantId=`: required for platform accounts, ignored for tenant actors. */
export class TenantScopeQueryDto {
  @IsOptional()
  @IsUuidLike()
  tenantId?: string;
}
