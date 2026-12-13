import { ConflictException } from '@nestjs/common';

/**
 * 409 for a downstream request while the session has several effective branches and none is
 * chosen (Dynamic RBAC BR-AB-03). `error` in the envelope = `ACTIVE_BRANCH_REQUIRED`.
 */
export class ActiveBranchRequiredException extends ConflictException {
  constructor() {
    super('Pilih cabang aktif terlebih dahulu');
    this.name = 'ACTIVE_BRANCH_REQUIRED';
  }
}
