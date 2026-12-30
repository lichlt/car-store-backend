import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { EntityManager } from "typeorm";
import { AuditService } from "../audit/audit.service";
import { RedisService } from "../redis/redis.service";
import { LoginChallengeDto } from "./auth.dto";
import { resolveAdminAuthorization } from "./admin-authorization";
import {
  Injectable,
  UnauthorizedException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, IsNull, MoreThan } from "typeorm";
import { Response } from "express";
import * as bcrypt from "bcryptjs";

import { User, UserStatus } from "../users/entities/user.entity";
import { LoginOtpToken } from "./entities/login-otp-token.entity";
import { PasswordResetToken } from "./entities/password-reset-token.entity";
import { MailService } from "./mail.service";
import {
  hashToken,
  generateOtp,
  generateSecureToken,
  normalizeEmail,
} from "../../common/utils/crypto.utils";
import { MolTokenService, MOL_TOKEN_COOKIE } from "./mol-token.service";

const LOGIN_OTP_MAX_ATTEMPTS = 5;
const PASSWORD_RESET_TTL_MINUTES = 30;

export function serializeAdmin(user: User): Record<string, unknown> {
  const adminObj = { ...user } as Record<string, unknown>;
  delete adminObj.passwordHash;
  delete adminObj.tokenVersion;
  delete adminObj.deletedAt;
  return adminObj;
}

export function setMOLTokenCookie(
  res: Response,
  token: string,
  configService: ConfigService,
): void {
  const isProduction = configService.get<string>("NODE_ENV") === "production";
  const durationSeconds =
    configService.get<number>("MOL_TOKEN_DURATION_SECONDS") ?? 600;
  const cookieDomain = configService.get<string>("COOKIE_DOMAIN");
  res.cookie(MOL_TOKEN_COOKIE, token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    domain: cookieDomain || undefined,
    path: "/api",
    maxAge: durationSeconds * 1000,
  });
}

export function clearMOLTokenCookie(
  res: Response,
  configService: ConfigService,
): void {
  const cookieDomain = configService.get<string>("COOKIE_DOMAIN");
  res.cookie(MOL_TOKEN_COOKIE, "", {
    httpOnly: true,
    path: "/api",
    domain: cookieDomain || undefined,
    maxAge: 0,
  });
}

export interface SessionResult {
  admin: Record<string, unknown>;
  role: string;
  permissions: string[];
}

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,

    @InjectRepository(PasswordResetToken)
    private readonly pwdResetTokenRepo: Repository<PasswordResetToken>,

    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly molTokenService: MolTokenService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  private getOtpTtlMinutes(): number {
    return this.configService.get<number>("LOGIN_OTP_TTL_MINUTES", 10);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 1. Request Login OTP
  // ─────────────────────────────────────────────────────────────────────────
  private async limit(key: string, max: number) {
    const client = this.redis.getClient();
    const bucket =
      "admin-login:" + hashToken(key) + ":" + Math.floor(Date.now() / 300000);
    const results = await client
      .multi()
      .incr(bucket)
      .expire(bucket, 300)
      .exec();
    if (!results || results.some(([error]) => error))
      throw new ServiceUnavailableException();
    if (Number(results[0][1]) > max)
      throw new HttpException("Too many attempts", 429);
  }

  private async lockedUser(db: EntityManager, id: string) {
    const user = await db
      .createQueryBuilder(User, "u")
      .addSelect("u.passwordHash")
      .where("u.id = :id AND u.deletedAt IS NULL", { id })
      .setLock("pessimistic_write")
      .getOne();
    if (
      !user ||
      !(
        (user.status === UserStatus.ACTIVE && !user.mustChangePassword) ||
        (user.status === UserStatus.PENDING &&
          user.mustChangePassword &&
          user.temporaryPasswordExpiresAt &&
          user.temporaryPasswordExpiresAt > new Date())
      )
    )
      throw new UnauthorizedException("Invalid or expired credentials");
    return user;
  }

  private async challenge(
    db: EntityManager,
    id: string,
    changePassword = false,
  ) {
    const ref = await db.findOneBy(LoginOtpToken, { id, usedAt: IsNull() });
    if (!ref) throw new UnauthorizedException("Invalid or expired challenge");
    const user = await this.lockedUser(db, ref.userId);
    // Re-read after locking the account so a concurrent login, reset or verification wins only once.
    const token = await db
      .createQueryBuilder(LoginOtpToken, "t")
      .addSelect("t.pendingPasswordHash")
      .where("t.id = :id AND t.usedAt IS NULL", { id })
      .getOne();
    const expected = changePassword
      ? "CHANGE_PASSWORD"
      : user.mustChangePassword
        ? "FIRST_LOGIN"
        : "LOGIN";
    if (
      !token ||
      token.expiresAt <= new Date() ||
      token.attempts >= LOGIN_OTP_MAX_ATTEMPTS ||
      token.purpose !== expected ||
      (changePassword && !user.mustChangePassword) ||
      (expected === "FIRST_LOGIN" && !token.pendingPasswordHash)
    )
      throw new UnauthorizedException("Invalid or expired challenge");
    return { user, token };
  }

  private async consume(db: EntityManager, userId: string) {
    await db.update(
      LoginOtpToken,
      { userId, usedAt: IsNull() },
      { usedAt: new Date(), pendingPasswordHash: null },
    );
  }

  private async issueChallenge(
    db: EntityManager,
    user: User,
    pendingPasswordHash: string | null = null,
  ): Promise<LoginChallengeDto> {
    await this.consume(db, user.id);
    const purpose = !user.mustChangePassword
      ? "LOGIN"
      : pendingPasswordHash
        ? "FIRST_LOGIN"
        : "CHANGE_PASSWORD";
    const otp = purpose === "CHANGE_PASSWORD" ? null : generateOtp();
    const ttl = otp ? this.getOtpTtlMinutes() : 10;
    const expiresAt = new Date(
      Math.min(
        Date.now() + ttl * 60000,
        user.temporaryPasswordExpiresAt?.getTime() ?? Infinity,
      ),
    );
    if (expiresAt <= new Date())
      throw new UnauthorizedException("Expired credentials");
    const saved = await db.save(LoginOtpToken, {
      userId: user.id,
      purpose,
      pendingPasswordHash,
      expiresAt,
      codeHash: hashToken(otp ?? generateSecureToken(32)),
    });
    // A failed delivery rolls back the replacement so the previous challenge can retry.
    if (otp) {
      try {
        await this.mailService.sendLoginOtp(user.email, otp, user.fullName);
      } catch {
        throw new ServiceUnavailableException("OTP_DELIVERY_FAILED");
      }
    }
    return {
      nextStep: otp ? "VERIFY_OTP" : "CHANGE_PASSWORD",
      challengeId: saved.id,
      expiresAt,
    };
  }

  async requestLoginOtp(email: string, password: string) {
    const normalized = normalizeEmail(email);
    await this.limit("password:" + normalized, 10);
    const account = await this.userRepo
      .createQueryBuilder("u")
      .addSelect("u.passwordHash")
      .where("u.email = :email AND u.deletedAt IS NULL", { email: normalized })
      .getOne();
    const match = await bcrypt.compare(
      password,
      account?.passwordHash ??
        "$2a$12$e8k8fT9jQ.uT5N5cRkQO5eK8fT9jQ.uT5N5cRkQO5eK8fT9jQ.uT",
    );
    if (!account || !match)
      throw new UnauthorizedException("Invalid email or password");
    return this.userRepo.manager.transaction(async (db) => {
      const user = await this.lockedUser(db, account.id);
      if (
        account.passwordHash !== user.passwordHash ||
        user.email !== normalized
      )
        throw new UnauthorizedException("Invalid credentials");
      return this.issueChallenge(db, user);
    });
  }

  async firstLoginPassword(id: string, password: string) {
    return this.userRepo.manager.transaction(async (db) => {
      const { user } = await this.challenge(db, id, true);
      await this.limit("change:" + user.id, 5);
      if (
        Buffer.byteLength(password) > 72 ||
        (await bcrypt.compare(password, user.passwordHash))
      )
        throw new BadRequestException("INVALID_NEW_PASSWORD");
      return this.issueChallenge(db, user, await bcrypt.hash(password, 12));
    });
  }

  async resendLoginOtp(id: string) {
    return this.userRepo.manager.transaction(async (db) => {
      const { user, token } = await this.challenge(db, id);
      await this.limit("resend:" + user.id, 3);
      return this.issueChallenge(db, user, token.pendingPasswordHash);
    });
  }

  async verifyLoginOtp(
    challengeId: string,
    otp: string,
    deviceId: string,
    res?: Response,
  ): Promise<SessionResult> {
    const user = await this.userRepo.manager.transaction(async (db) => {
      const { user: account, token } = await this.challenge(db, challengeId);
      if (hashToken(otp) !== token.codeHash) {
        await db.increment(LoginOtpToken, { id: token.id }, "attempts", 1);
        if (token.attempts + 1 >= LOGIN_OTP_MAX_ATTEMPTS)
          await this.consume(db, account.id);
        return null;
      }
      await this.consume(db, account.id);
      await db.update(User, account.id, {
        lastLoginAt: new Date(),
        ...(account.mustChangePassword && {
          passwordHash: token.pendingPasswordHash!,
          status: UserStatus.ACTIVE,
          mustChangePassword: false,
          temporaryPasswordExpiresAt: null,
        }),
      });
      const active = await db
        .createQueryBuilder(User, "u")
        .addSelect("u.tokenVersion")
        .leftJoinAndSelect("u.role", "role")
        .leftJoinAndSelect("role.permissions", "permission")
        .where("u.id = :id", { id: account.id })
        .getOneOrFail();
      if (account.mustChangePassword)
        await this.audit.log(
          {
            actor: {
              id: active.id,
              email: active.email,
              fullName: active.fullName,
              role: active.role.code,
            },
            module: "users",
            entityId: active.id,
            action: "ACTIVATE",
            diff: { status: { from: account.status, to: active.status } },
          },
          db,
        );
      return active;
    });
    // Throw outside the transaction to retain failed attempts.
    if (!user)
      throw new UnauthorizedException("Login code is invalid or expired");

    const { roleCode, permissions } = resolveAdminAuthorization(user);

    // Issue MOLToken
    const molToken = await this.molTokenService.issue(
      {
        audience: "admin",
        userId: user.id,
        tokenVersion: user.tokenVersion,
      },
      deviceId,
    );

    if (res) {
      setMOLTokenCookie(res, molToken, this.configService);
    }

    return {
      admin: serializeAdmin(user),
      role: roleCode,
      permissions,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Revoke sessions
  async revokeAllAdminSessions(userId: string): Promise<void> {
    await Promise.all([
      this.molTokenService.revokeAll("admin", userId),
      this.userRepo.increment({ id: userId }, "tokenVersion", 1),
    ]);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 5. Change Password
  // ─────────────────────────────────────────────────────────────────────────
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    const user = await this.userRepo
      .createQueryBuilder("user")
      .addSelect("user.passwordHash")
      .where("user.id = :id", { id: userId })
      .andWhere("user.deletedAt IS NULL")
      .getOne();

    if (!user || !(await user.comparePassword(currentPassword))) {
      throw new UnauthorizedException("Current password is incorrect");
    }

    const result = await this.userRepo.update(
      {
        id: user.id,
        status: UserStatus.ACTIVE,
        passwordHash: user.passwordHash,
      },
      { passwordHash: await bcrypt.hash(newPassword, 10) },
    );
    if (!result.affected)
      throw new UnauthorizedException("Credentials changed");
    await this.revokeAllAdminSessions(user.id);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 6. Request Password Reset
  // ─────────────────────────────────────────────────────────────────────────
  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.userRepo.findOne({
      where: {
        email: normalizeEmail(email),
        status: UserStatus.ACTIVE,
        deletedAt: IsNull(),
      },
    });

    if (!user) return;

    await this.pwdResetTokenRepo.update(
      { userId: user.id, usedAt: IsNull() },
      { usedAt: new Date() },
    );

    const raw = generateSecureToken(32);
    const token = this.pwdResetTokenRepo.create({
      userId: user.id,
      tokenHash: hashToken(raw),
      expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000),
    });
    await this.pwdResetTokenRepo.save(token);

    const frontendUrl = this.configService.get<string>(
      "FRONTEND_URL",
      "http://localhost:3000",
    );
    const resetUrl = `${frontendUrl.replace(/\/$/, "")}/reset-password?token=${encodeURIComponent(raw)}`;

    this.mailService
      .sendPasswordReset(user.email, resetUrl, user.fullName)
      .catch((err) => {
        console.error("Password reset email delivery failed:", err);
      });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 7. Reset Password
  // ─────────────────────────────────────────────────────────────────────────
  async resetPassword(rawToken: string, newPassword: string): Promise<void> {
    const tokenHash = hashToken(rawToken);
    const token = await this.pwdResetTokenRepo.findOne({
      where: {
        tokenHash,
        usedAt: IsNull(),
        expiresAt: MoreThan(new Date()),
      },
    });

    if (!token) {
      throw new HttpException(
        "Password reset token is invalid or expired",
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    token.usedAt = new Date();
    await this.pwdResetTokenRepo.save(token);

    const user = await this.userRepo
      .createQueryBuilder("user")
      .addSelect("user.passwordHash")
      .where("user.id = :id", { id: token.userId })
      .andWhere("user.deletedAt IS NULL")
      .getOne();

    if (!user || user.status !== "ACTIVE") {
      throw new HttpException(
        "Password reset token is invalid",
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const result = await this.userRepo.update(
      {
        id: user.id,
        status: UserStatus.ACTIVE,
        passwordHash: user.passwordHash,
      },
      { passwordHash: await bcrypt.hash(newPassword, 10) },
    );
    if (!result.affected)
      throw new UnauthorizedException("Credentials changed");
    await this.revokeAllAdminSessions(user.id);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 8. Authorization & Admin Retrieval Helpers
  // ─────────────────────────────────────────────────────────────────────────
  async getAdminById(id: string): Promise<User> {
    const user = await this.userRepo
      .createQueryBuilder("user")
      .leftJoinAndSelect("user.role", "role")
      .leftJoinAndSelect("role.permissions", "permission")
      .where("user.id = :id", { id })
      .andWhere("user.deletedAt IS NULL")
      .getOne();

    if (!user) {
      throw new NotFoundException("Admin not found");
    }

    return user;
  }
}
