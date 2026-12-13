import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SessionContextEntity } from '../entities/session-context.entity';

/** Active branch per login session (Dynamic RBAC spec BR-AB-01). */
@Injectable()
export class SessionContextRepository {
  constructor(
    @InjectRepository(SessionContextEntity)
    private readonly repository: Repository<SessionContextEntity>,
  ) {}

  async findActiveBranchId(sessionId: string): Promise<string | null> {
    const row = await this.repository.findOne({ where: { sessionId } });
    return row?.activeBranchId ?? null;
  }

  async setActiveBranch(sessionId: string, activeBranchId: string): Promise<void> {
    await this.repository.upsert({ sessionId, activeBranchId }, ['sessionId']);
  }
}
