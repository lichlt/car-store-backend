import { MigrationInterface, QueryRunner } from "typeorm";

export class AdminActivation1798600000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`ALTER TABLE users
      ADD COLUMN must_change_password boolean NOT NULL DEFAULT false,
      ADD COLUMN temporary_password_expires_at timestamptz`);
    await db.query(`ALTER TABLE login_otp_tokens
      ADD COLUMN purpose varchar NOT NULL DEFAULT 'LOGIN',
      ADD COLUMN pending_password_hash varchar`);
  }

  async down(db: QueryRunner) {
    await db.query(
      "ALTER TABLE login_otp_tokens DROP COLUMN purpose, DROP COLUMN pending_password_hash",
    );
    await db.query(
      "ALTER TABLE users DROP COLUMN must_change_password, DROP COLUMN temporary_password_expires_at",
    );
  }
}
