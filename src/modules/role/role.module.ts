import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PermissionGuard } from '../../shared/auth/guards/permission.guard';
import { AuditModule } from '../audit/audit.module';
import { BranchModule } from '../branch/branch.module';
import { TenantModule } from '../tenant/tenant.module';
import { UserModule } from '../user/user.module';
import {
  PlatformMenuController,
  PlatformPermissionController,
  RoleTemplateController,
} from './controllers/platform.controller';
import { PermissionController, RoleController } from './controllers/role.controller';
import { PermissionEntity } from './entities/permission.entity';
import { PlatformMenuEntity } from './entities/platform-menu.entity';
import { RolePermissionEntity } from './entities/role-permission.entity';
import { RoleEntity } from './entities/role.entity';
import { SessionContextEntity } from './entities/session-context.entity';
import { UserRoleEntity } from './entities/user-role.entity';
import { PermissionRepository } from './repositories/permission.repository';
import { PlatformMenuRepository } from './repositories/platform-menu.repository';
import { RoleRepository } from './repositories/role.repository';
import { SessionContextRepository } from './repositories/session-context.repository';
import { UserRoleRepository } from './repositories/user-role.repository';
import { AccessPolicyService } from './services/access-policy.service';
import { ActiveBranchService } from './services/active-branch.service';
import { ActiveContextService } from './services/active-context.service';
import { PlatformMenuService } from './services/platform-menu.service';
import { PlatformPermissionService } from './services/platform-permission.service';
import { RoleTemplateService } from './services/role-template.service';
import { RoleService } from './services/role.service';

/**
 * Dynamic RBAC: CISO menu/permission catalog, role templates, tenant roles, the active-context
 * resolver and the active branch per session. User access (membership, scope, role assignment)
 * lives in `IdentityAdminModule` because it also needs user data.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      RoleEntity,
      PermissionEntity,
      RolePermissionEntity,
      UserRoleEntity,
      PlatformMenuEntity,
      SessionContextEntity,
    ]),
    UserModule,
    TenantModule,
    BranchModule,
    AuditModule,
  ],
  controllers: [
    RoleController,
    PermissionController,
    PlatformMenuController,
    PlatformPermissionController,
    RoleTemplateController,
  ],
  // PermissionGuard must be registered after SessionGuard (AuthCoreModule is scanned first).
  providers: [
    UserRoleRepository,
    RoleRepository,
    PermissionRepository,
    PlatformMenuRepository,
    SessionContextRepository,
    ActiveContextService,
    ActiveBranchService,
    AccessPolicyService,
    RoleService,
    RoleTemplateService,
    PlatformMenuService,
    PlatformPermissionService,
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
  exports: [
    ActiveContextService,
    ActiveBranchService,
    AccessPolicyService,
    UserRoleRepository,
    RoleService,
    RoleTemplateService,
    PlatformMenuService,
  ],
})
export class RoleModule {}
