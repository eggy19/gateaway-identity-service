import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogController } from './controllers/audit-log.controller';
import { TenantAuditLogEntity } from './entities/tenant-audit-log.entity';
import { TenantAuditLogRepository } from './repositories/tenant-audit-log.repository';
import { AuditService } from './services/audit.service';

/** Access-management audit (Dynamic RBAC §5.7). Leaf module: imports no other feature module. */
@Module({
  imports: [TypeOrmModule.forFeature([TenantAuditLogEntity])],
  controllers: [AuditLogController],
  providers: [TenantAuditLogRepository, AuditService],
  exports: [AuditService],
})
export class AuditModule {}
