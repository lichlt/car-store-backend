import { LoginOtpToken } from "../auth/entities/login-otp-token.entity";
import { PasswordResetToken } from "../auth/entities/password-reset-token.entity";
import { MailService } from "../auth/mail.service";
import { AdminActivation1798600000000 } from "../../database/migrations/1798600000000-AdminActivation";
import { AuditService } from "../audit/audit.service";
import { ActivityLog } from "../audit/entities/activity-log.entity";
import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Permission as Codes } from "../../common/constants/permissions.constants";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { MolAuthGuard } from "../../common/guards/mol-auth.guard";
import { PermissionsGuard } from "../../common/guards/permissions.guard";
import type { RequestUser } from "../../common/types/jwt-payload.interface";
import { MOL_TOKEN_COOKIE, MolTokenService } from "../auth/mol-token.service";
import { randomUUID } from "crypto";
import { DataSource } from "typeorm";
import { Role } from "./entities/role.entity";
import { User, UserStatus } from "./entities/user.entity";
import { Permission } from "./entities/permission.entity";
import { UsersService } from "./users.service";
import { InitialSchema1700000000000 } from "../../database/migrations/1700000000000-InitialSchema";
import { seedPermissions } from "../../database/seeds/permissions.seed";
import { ROLE_DEFINITIONS, seedRoles } from "../../database/seeds/roles.seed";

const url = process.env.RBAC_TEST_DATABASE_URL;
(url ? describe : describe.skip)("RBAC on PostgreSQL", () => {
  const schema = "rbac_test_" + randomUUID().replace(/-/g, "");
  const db = new DataSource({
    type: "postgres",
    url,
    schema,
    entities: [
      User,
      Role,
      Permission,
      ActivityLog,
      LoginOtpToken,
      PasswordResetToken,
    ],
    uuidExtension: "pgcrypto",
    installExtensions: false,
    extra: { options: "-c search_path=" + schema + ",pg_catalog" },
  });
  let created = false;
  beforeAll(async () => {
    await db.initialize();
    await db.query("CREATE SCHEMA " + schema);
    created = true;
    await db.transaction((manager) =>
      new InitialSchema1700000000000()
        .up(manager.queryRunner!)
        .then(() =>
          new AdminActivation1798600000000().up(manager.queryRunner!),
        ),
    );
    await seedPermissions(db);
    await seedRoles(db);
  });
  afterAll(async () => {
    try {
      if (created) await db.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      if (db.isInitialized) await db.destroy();
    }
  });

  it("accepts only the two supported roles", async () => {
    await expect(
      db.query("INSERT INTO roles(code,name) VALUES ('VIEWER','Viewer')"),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "roles_supported_codes",
    });
    const roles = db.getRepository(Role);
    const admin = await roles.findOneByOrFail({ code: "ADMIN" });
    const superAdmin = await roles.findOneByOrFail({ code: "SUPER_ADMIN" });
    expect(await roles.count()).toBe(2);
    for (const role of [admin, superAdmin]) {
      expect(role.permissions.map((p) => p.code).sort()).toEqual(
        [
          ...ROLE_DEFINITIONS.find((r) => r.code === role.code)!.permissions,
        ].sort(),
      );
    }
  });

  it("applies current DB permissions to an existing session after a demotion or permission edit", async () => {
    const reflector = new Reflector();
    class ProtectedEndpoint {
      @RequirePermissions(Codes.USERS_ASSIGN_ROLE)
      assignRole() {}
    }
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      const manager = runner.manager;
      const users = manager.getRepository(User);
      const roles = manager.getRepository(Role);
      const admin = await roles.findOneByOrFail({ code: "ADMIN" });
      const superAdmin = await roles.findOneByOrFail({ code: "SUPER_ADMIN" });
      const account = await users.save(
        users.create({
          role: superAdmin,
          email: "session@example.test",
          username: "session",
          fullName: "Session test",
          passwordHash: "unused",
        }),
      );
      const req = {
        headers: {},
        cookies: { [MOL_TOKEN_COOKIE]: "existing-session" },
      } as {
        headers: object;
        cookies: Record<string, string>;
        user?: RequestUser;
      };
      const context = {
        getClass: () => ProtectedEndpoint,
        getHandler: () => ProtectedEndpoint.prototype.assignRole,
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext;
      const session = {
        authenticateMOLToken: jest.fn().mockResolvedValue({
          userId: account.id,
          roleCode: "SUPER_ADMIN",
          permissions: [Codes.USERS_ASSIGN_ROLE],
          tokenVersion: 0,
        }),
      } as unknown as MolTokenService;
      const auth = new MolAuthGuard(reflector, session, users);
      const access = new PermissionsGuard(reflector);
      await auth.canActivate(context);
      expect(access.canActivate(context)).toBe(true);
      await users.update(account.id, { role: admin });
      await auth.canActivate(context);
      expect(req.user?.role).toBe("ADMIN");
      expect(() => access.canActivate(context)).toThrow(ForbiddenException);
      await manager.query(
        "DELETE FROM role_permissions WHERE role_id=$1 AND permission_id IN (SELECT id FROM permissions WHERE code=$2)",
        [admin.id, Codes.LEADS_VIEW],
      );
      await auth.canActivate(context);
      expect(req.user?.permissions).not.toContain(Codes.LEADS_VIEW);
      expect(req.user?.tokenVersion).toBe(0);
      await users.increment({ id: account.id }, "tokenVersion", 1);
      await expect(auth.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it("keeps token versions stable across RBAC changes and protects the last super admin", async () => {
    const users = db.getRepository(User);
    const roles = db.getRepository(Role);
    const admin = await roles.findOneByOrFail({ code: "ADMIN" });
    const superAdmin = await roles.findOneByOrFail({ code: "SUPER_ADMIN" });
    await db.query(`INSERT INTO users(email,username,full_name,password_hash,role_id)
      SELECT code, code, code, 'unused', id FROM roles`);
    const account = await users.findOneByOrFail({ username: "ADMIN" });
    const superUser = await users.findOneByOrFail({ username: "SUPER_ADMIN" });
    const mail = { sendTemporaryPassword: jest.fn() };
    const service = new UsersService(
      users,
      roles,
      db.getRepository(Permission),
      new AuditService(db.getRepository(ActivityLog)),
      mail as unknown as MailService,
    );
    const grant = { roleId: superAdmin.id };
    await expect(
      service.updateRole(superUser.id, { roleId: admin.id }, account.id),
    ).rejects.toThrow("SUPER_ADMIN_ACCESS_REQUIRED");
    await expect(
      service.updateRole(superUser.id, { roleId: admin.id }, superUser.id),
    ).rejects.toThrow("CANNOT_CHANGE_OWN_ROLE");
    await expect(service.remove(superUser.id, superUser.id)).rejects.toThrow(
      "CANNOT_MODIFY_LAST_SUPER_ADMIN",
    );
    await service.updateRole(account.id, grant, superUser.id);
    const logs = db.getRepository(ActivityLog);
    expect(await logs.count()).toBe(1);
    expect(await logs.findOneByOrFail({ entityId: account.id })).toMatchObject({
      actor: { id: superUser.id },
      action: "UPDATE_ROLE",
      diff: { role: { from: "ADMIN", to: "SUPER_ADMIN" } },
    });
    const create = {
      ...grant,
      email: "third@example.test",
      fullName: "Third",
    };
    const third = await service.create(create, superUser.id);
    expect(third.status).toBe("PENDING");
    expect(third.passwordHash).toBeUndefined();
    expect(third.mustChangePassword).toBe(true);
    await expect(
      service.update(third.id, { status: UserStatus.ACTIVE }, superUser.id),
    ).rejects.toThrow("ACTIVATION_REQUIRED");
    await expect(
      service.temporaryPassword(superUser.id, superUser.id),
    ).rejects.toThrow("CANNOT_RESET_OWN_PASSWORD");
    await service.temporaryPassword(third.id, superUser.id);
    expect(mail.sendTemporaryPassword).toHaveBeenCalledTimes(2);
    expect(mail.sendTemporaryPassword.mock.calls[0][1]).not.toBe(
      mail.sendTemporaryPassword.mock.calls[1][1],
    );
    const fourth = {
      ...create,
      email: "fourth@example.test",
    };
    const fourthUser = await service.create(fourth, superUser.id);
    expect(await logs.countBy({ action: "CREATE" })).toBe(2);
    await service.remove(fourthUser.id, superUser.id);
    await service.remove(third.id, superUser.id);
    const results = await Promise.allSettled([
      service.remove(superUser.id, account.id),
      service.updateRole(account.id, { roleId: admin.id }, superUser.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failure = results.find(
      (r) => r.status === "rejected",
    ) as PromiseRejectedResult;
    expect(failure.reason.message).toBe("SUPER_ADMIN_ACCESS_REQUIRED");
    const surviving = await db.query(
      "SELECT id,token_version FROM users WHERE role_id=$1 AND deleted_at IS NULL",
      [superAdmin.id],
    );
    expect(surviving).toHaveLength(1);
    await db.query(
      "DELETE FROM role_permissions WHERE role_id=$1 AND permission_id=$2",
      [superAdmin.id, superAdmin.permissions[0].id],
    );
    const [updated] = await db.query(
      "SELECT token_version FROM users WHERE id=$1",
      [surviving[0].id],
    );
    expect(surviving[0].token_version).toBe(0);
    expect(updated.token_version).toBe(0);
  });
});
