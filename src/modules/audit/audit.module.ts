import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TenantAuditLogEntity } from './entities/tenant-audit-log.entity';
import { TenantAuditLogRepository } from './repositories/tenant-audit-log.repository';
import { AuditService } from './services/audit.service';

/**
 * Access-management audit (Dynamic RBAC §5.7). Leaf module: imports no other feature module, so
 * its controller lives in `IdentityAdminModule` (it needs `AccessPolicyService`, BR-BR-10).
 */
@Module({
  imports: [TypeOrmModule.forFeature([TenantAuditLogEntity])],
  providers: [TenantAuditLogRepository, AuditService],
  exports: [AuditService],
})
export class AuditModule {}
