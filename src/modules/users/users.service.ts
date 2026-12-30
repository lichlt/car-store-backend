import { randomBytes, randomUUID } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import { MailService } from "../auth/mail.service";
import { LoginOtpToken } from "../auth/entities/login-otp-token.entity";
import { PasswordResetToken } from "../auth/entities/password-reset-token.entity";
import { AuditService } from "../audit/audit.service";
import {
  Permission as Codes,
  type PermissionCode,
} from "../../common/constants/permissions.constants";
import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  ConflictException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, ILike, IsNull, FindOptionsWhere } from "typeorm";
import * as bcrypt from "bcryptjs";

import { User, UserStatus } from "./entities/user.entity";
import { Role } from "./entities/role.entity";
import { Permission } from "./entities/permission.entity";
import { PaginatedResult, paginate } from "../../common/dto/pagination.dto";
import {
  ListUsersDto,
  CreateUserDto,
  UpdateUserDto,
  UpdateRoleDto,
} from "./users.dto";

// ──────────────────────────────────────────────────────────────────────────────
// Constants
// ──────────────────────────────────────────────────────────────────────────────
const BCRYPT_ROUNDS = 12;
const SUPER_ADMIN_ROLE_CODE = "SUPER_ADMIN";

// ──────────────────────────────────────────────────────────────────────────────
// UsersService
// ──────────────────────────────────────────────────────────────────────────────
@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,

    @InjectRepository(Role)
    private readonly roleRepo: Repository<Role>,

    @InjectRepository(Permission)
    private readonly permissionRepo: Repository<Permission>,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  // ─── List / search users ───────────────────────────────────────────────────
  async findAll(dto: ListUsersDto): Promise<PaginatedResult<User>> {
    const where: FindOptionsWhere<User>[] = [];
    const baseWhere: FindOptionsWhere<User> = { deletedAt: IsNull() };

    if (dto.status) baseWhere.status = dto.status;
    if (dto.roleId) baseWhere.role = { id: dto.roleId };

    if (dto.search) {
      // Fan out the search across multiple fields
      const searchValue = `%${dto.search}%`;
      where.push(
        { ...baseWhere, email: ILike(searchValue) },
        { ...baseWhere, username: ILike(searchValue) },
        { ...baseWhere, fullName: ILike(searchValue) },
        { ...baseWhere, phone: ILike(searchValue) },
      );
    } else {
      where.push(baseWhere);
    }

    const [items, total] = await this.userRepo.findAndCount({
      where,
      relations: ["role"],
      // passwordHash is select:false on the entity — won't be returned
      order: { createdAt: "DESC" },
      skip: ((dto.page ?? 1) - 1) * (dto.limit ?? 20),
      take: dto.limit ?? 20,
    });

    return paginate(items, total, dto);
  }

  // ─── Find by ID ────────────────────────────────────────────────────────────
  async findById(id: string): Promise<User> {
    return this.loadUser(this.userRepo, id);
  }

  private async loadUser(users: Repository<User>, id: string): Promise<User> {
    if (users.manager.queryRunner?.isTransactionActive) {
      await users.findOne({
        where: { id },
        lock: { mode: "pessimistic_write" },
      });
    }
    const user = await users.findOne({
      where: { id, deletedAt: IsNull() },
      relations: ["role", "role.permissions"],
    });

    if (!user) throw new NotFoundException(`User ${id} not found`);
    return user;
  }

  // ─── Create user ───────────────────────────────────────────────────────────
  async create(dto: CreateUserDto, actorId: string): Promise<User> {
    const password = randomBytes(18).toString("base64url");
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const account = await this.withUserWriteLock(
      actorId,
      [Codes.USERS_CREATE, Codes.USERS_ASSIGN_ROLE],
      async (users, actor) => {
        const role = await this.assignmentRole(users, dto.roleId);
        const email = dto.email.trim().toLowerCase();
        if (await users.findOneBy({ email }))
          throw new ConflictException("EMAIL_ALREADY_EXISTS");
        const saved = await users.save(
          users.create({
            email,
            username: randomUUID(),
            fullName: dto.fullName.trim(),
            phone: dto.phone,
            role,
            ...this.temporaryCredentials(passwordHash),
          }),
        );
        await this.logChange(users, actor, saved, "CREATE", {
          role: { from: null, to: role.code },
          status: saved.status,
        });
        return this.loadUser(users, saved.id);
      },
    );
    await this.deliverPassword(account, password);
    return account;
  }

  private temporaryCredentials(passwordHash: string) {
    return {
      passwordHash,
      status: UserStatus.PENDING,
      mustChangePassword: true,
      temporaryPasswordExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    };
  }

  private async deliverPassword(account: User, password: string) {
    try {
      await this.mail.sendTemporaryPassword(
        account.email,
        password,
        account.temporaryPasswordExpiresAt!,
      );
    } catch {
      // The pending account is committed. A retry must generate a different password.
      throw new ServiceUnavailableException(
        "TEMPORARY_PASSWORD_DELIVERY_FAILED",
      );
    }
  }

  async temporaryPassword(id: string, actorId: string) {
    const password = randomBytes(18).toString("base64url");
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const account = await this.withUserWriteLock(
      actorId,
      [Codes.USERS_UPDATE, Codes.USERS_ASSIGN_ROLE],
      async (users, actor) => {
        if (actor.id === id)
          throw new ForbiddenException("CANNOT_RESET_OWN_PASSWORD");
        const user = await this.loadUser(users, id);
        if (user.status === UserStatus.INACTIVE)
          throw new ConflictException("ADMIN_INACTIVE");
        if (
          user.role.code === SUPER_ADMIN_ROLE_CODE &&
          user.status === UserStatus.ACTIVE
        )
          await this.guardLastSuperAdmin(users, id);
        await users.update(id, {
          ...this.temporaryCredentials(hash),
          tokenVersion: () => "token_version + 1",
        });
        await this.invalidateChallenges(users, id);
        await this.logChange(users, actor, user, "ISSUE_TEMPORARY_PASSWORD", {
          status: { from: user.status, to: UserStatus.PENDING },
        });
        return this.loadUser(users, id);
      },
    );
    await this.deliverPassword(account, password);
  }

  private async invalidateChallenges(users: Repository<User>, userId: string) {
    const where = { userId, usedAt: IsNull() };
    const usedAt = new Date();
    await users.manager.update(LoginOtpToken, where, {
      usedAt,
      pendingPasswordHash: null,
    });
    await users.manager.update(PasswordResetToken, where, { usedAt });
  }

  // ─── Update user profile ───────────────────────────────────────────────────
  async update(id: string, dto: UpdateUserDto, actorId: string): Promise<User> {
    return this.withUserWriteLock(
      actorId,
      [Codes.USERS_UPDATE],
      async (users, actor) => {
        const user = await this.loadUser(users, id);

        const previousStatus = user.status;
        const emailChanged =
          dto.email && dto.email.trim().toLowerCase() !== user.email;
        if (
          dto.status === UserStatus.PENDING ||
          (previousStatus === UserStatus.PENDING &&
            (dto.status || emailChanged))
        )
          throw new ConflictException("ACTIVATION_REQUIRED");
        if (emailChanged || (dto.status && dto.status !== previousStatus))
          await this.invalidateChallenges(users, id);
        // Protect last SUPER_ADMIN from being deactivated
        if (
          dto.status &&
          dto.status !== "ACTIVE" &&
          user.role?.code === SUPER_ADMIN_ROLE_CODE
        ) {
          await this.guardLastSuperAdmin(users, id);
        }

        // Email uniqueness check
        if (dto.email && dto.email.toLowerCase().trim() !== user.email) {
          const existing = await users.findOne({
            where: { email: dto.email.toLowerCase().trim() },
          });
          if (existing) throw new ConflictException("EMAIL_ALREADY_EXISTS");
        }

        Object.assign(user, {
          ...(dto.email && { email: dto.email.toLowerCase().trim() }),
          ...(dto.fullName !== undefined && { fullName: dto.fullName }),
          ...(dto.phone !== undefined && { phone: dto.phone }),
          ...(dto.avatarUrl !== undefined && { avatarUrl: dto.avatarUrl }),
          ...(dto.status !== undefined && { status: dto.status }),
        });

        const saved = await users.save(user);
        if (previousStatus !== saved.status) {
          await this.logChange(users, actor, saved, "UPDATE_STATUS", {
            status: { from: previousStatus, to: saved.status },
          });
        }
        return saved;
      },
    );
  }

  // ─── Update role ───────────────────────────────────────────────────────────
  async updateRole(
    id: string,
    dto: UpdateRoleDto,
    actorId: string,
  ): Promise<User> {
    return this.withUserWriteLock(
      actorId,
      [Codes.USERS_ASSIGN_ROLE],
      async (users, actor) => {
        const user = await this.loadUser(users, id);

        if (user.id === actor.id)
          throw new ForbiddenException("CANNOT_CHANGE_OWN_ROLE");
        const role = await this.assignmentRole(users, dto.roleId);
        const previousRole = user.role.code;
        if (previousRole === role.code) return user;
        if (
          user.role.code === SUPER_ADMIN_ROLE_CODE &&
          user.status === UserStatus.ACTIVE
        )
          await this.guardLastSuperAdmin(users, id);
        user.role = role;
        const saved = await users.save(user);
        await this.logChange(users, actor, saved, "UPDATE_ROLE", {
          role: { from: previousRole, to: role.code },
        });
        return saved;
      },
    );
  }

  // ─── Soft delete ───────────────────────────────────────────────────────────
  async remove(id: string, actorId: string): Promise<void> {
    return this.withUserWriteLock(
      actorId,
      [Codes.USERS_DELETE],
      async (users, actor) => {
        const user = await this.loadUser(users, id);

        if (user.role?.code === SUPER_ADMIN_ROLE_CODE) {
          await this.guardLastSuperAdmin(users, id);
        }

        await users.update(id, { deletedAt: new Date() });
        await this.logChange(users, actor, user, "DELETE", {
          role: user.role.code,
        });
      },
    );
  }

  // ─── Roles & permissions ───────────────────────────────────────────────────
  async findRoles(): Promise<Role[]> {
    return this.roleRepo.find({
      relations: ["permissions"],
      order: { name: "ASC" },
    });
  }

  async findPermissions(): Promise<Permission[]> {
    return this.permissionRepo.find({ order: { code: "ASC" } });
  }

  // ─── Private helpers ───────────────────────────────────────────────────────

  private async assignmentRole(
    users: Repository<User>,
    roleId: string,
  ): Promise<Role> {
    const role = await users.manager.findOneBy(Role, { id: roleId });
    if (!role || !["ADMIN", SUPER_ADMIN_ROLE_CODE].includes(role.code)) {
      throw new NotFoundException("ROLE_NOT_FOUND");
    }
    return role;
  }

  private async logChange(
    users: Repository<User>,
    actor: User,
    target: User,
    action: string,
    diff: Record<string, unknown>,
  ) {
    await this.audit.log(
      {
        actor: {
          id: actor.id,
          fullName: actor.fullName,
          email: actor.email,
          role: actor.role.code,
        },
        module: "users",
        action,
        entityId: target.id,
        diff,
      },
      users.manager,
    );
  }

  private withUserWriteLock<T>(
    actorId: string,
    required: PermissionCode[],
    work: (users: Repository<User>, actor: User) => Promise<T>,
  ): Promise<T> {
    return this.userRepo.manager.transaction(
      "READ COMMITTED",
      async (manager) => {
        // All demotions, status changes and deletions serialize on the same role row.
        await manager
          .createQueryBuilder(Role, "r")
          .setLock("pessimistic_write")
          .where("r.code = :code", { code: SUPER_ADMIN_ROLE_CODE })
          .getOneOrFail();
        const users = manager.getRepository(User);
        // Recheck after waiting for the lock, in case the actor lost access.
        const actor = await users
          .createQueryBuilder("actor")
          .innerJoinAndSelect("actor.role", "role")
          .leftJoinAndSelect("role.permissions", "permission")
          .where("actor.id = :actorId", { actorId })
          .andWhere("actor.deletedAt IS NULL")
          .andWhere("actor.status = :active", { active: UserStatus.ACTIVE })
          .getOne();
        if (
          !actor ||
          actor.role.code !== SUPER_ADMIN_ROLE_CODE ||
          !required.every((code) =>
            actor.role.permissions.some((p) => p.code === code),
          )
        ) {
          throw new ForbiddenException("SUPER_ADMIN_ACCESS_REQUIRED");
        }
        return work(users, actor);
      },
    );
  }

  /**
   * Throws 409 if the user being acted upon is the last active SUPER_ADMIN.
   * Call this before any destructive or demotion operation.
   */
  private async guardLastSuperAdmin(
    users: Repository<User>,
    excludeUserId: string,
  ): Promise<void> {
    const activeSuperAdmins = await users
      .createQueryBuilder("u")
      .innerJoin("u.role", "r")
      .where("r.code = :code", { code: SUPER_ADMIN_ROLE_CODE })
      .andWhere("u.status = :status", { status: "ACTIVE" })
      .andWhere("u.deletedAt IS NULL")
      .andWhere("u.id != :id", { id: excludeUserId })
      .getCount();

    if (activeSuperAdmins === 0) {
      throw new ConflictException("CANNOT_MODIFY_LAST_SUPER_ADMIN");
    }
  }
}
