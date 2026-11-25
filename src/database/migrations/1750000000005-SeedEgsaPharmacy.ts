import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * No-op sejak DF-02a / KT-03 (izin User 2026-11-25): seed demo Egsa tidak boleh jalan di
 * staging/prod. Nama, timestamp, dan class dipertahankan agar DB yang sudah menjalankan
 * migration ini (lokal, VM DEV) tetap konsisten; data Egsa yang ada tidak dihapus.
 * Seed DEV sekarang: `npm run seed:egsa` (src/database/seeds/egsa-pharmacy.seed.ts).
 */
export class SeedEgsaPharmacy1750000000005 implements MigrationInterface {
  name = 'SeedEgsaPharmacy1750000000005';

  public async up(_queryRunner: QueryRunner): Promise<void> {
    // no-op, lihat komentar di atas
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // no-op: revert tidak boleh menghapus data seed yang sudah ada
  }
}
