import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuditLogController } from '../audit/controllers/audit-log.controller';
import { BranchModule } from '../branch/branch.module';
import { BranchController } from '../branch/controllers/branch.controller';
import { RoleModule } from '../role/role.module';
import { TenantController } from '../tenant/controllers/tenant.controller';
import { TenantModule } from '../tenant/tenant.module';
import { UserController } from '../user/controllers/user.controller';
import { UserModule } from '../user/user.module';
import { UserAccessService } from './services/user-access.service';
import { UserAccessWriter } from './services/user-access.writer';
import { UserAdminService } from './services/user-admin.service';

/**
 * Hosts the Gateway admin endpoints that combine tenant/branch/user data with RBAC data.
 * `RoleModule` already imports `UserModule`, `TenantModule` and `BranchModule`, so these
 * controllers and their orchestration services live here to avoid a module cycle.
 */
@Module({
  imports: [UserModule, BranchModule, TenantModule, RoleModule, AuditModule],
  controllers: [TenantController, BranchController, UserController, AuditLogController],
  providers: [UserAdminService, UserAccessService, UserAccessWriter],
})
export class IdentityAdminModule {}
