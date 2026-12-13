import { IsEnum } from 'class-validator';
import { TenantUserStatus } from '../enums/tenant-user-status.enum';

export class MembershipStatusDto {
  @IsEnum(TenantUserStatus)
  status!: TenantUserStatus;
}
