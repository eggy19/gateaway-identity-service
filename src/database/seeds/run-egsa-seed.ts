/**
 * Entry point `npm run seed:egsa` (lokal) / `node dist/database/seeds/run-egsa-seed.js` (container DEV).
 * Hanya DEV/UAT: wajib SEED_EGSA_CONFIRM=yes agar tidak tak sengaja jalan di staging/prod.
 */
import dataSource from '../data-source';
import { seedEgsaPharmacy } from './egsa-pharmacy.seed';

async function main(): Promise<void> {
  if (process.env.SEED_EGSA_CONFIRM !== 'yes') {
    throw new Error('Seed Egsa hanya untuk DEV/UAT. Set SEED_EGSA_CONFIRM=yes untuk melanjutkan.');
  }
  await dataSource.initialize();
  const queryRunner = dataSource.createQueryRunner();
  await queryRunner.connect();
  await queryRunner.startTransaction();
  try {
    await seedEgsaPharmacy(queryRunner);
    await queryRunner.commitTransaction();
    console.log('Seed Egsa selesai (idempoten).');
  } catch (error) {
    await queryRunner.rollbackTransaction();
    throw error;
  } finally {
    await queryRunner.release();
    await dataSource.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
