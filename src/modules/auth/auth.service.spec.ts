import { RedisService } from "../redis/redis.service";
import { AuditService } from "../audit/audit.service";
import * as bcrypt from "bcryptjs";
import { Test, TestingModule } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { getRepositoryToken } from "@nestjs/typeorm";
import { AuthService } from "./auth.service";
import { User } from "../users/entities/user.entity";
import { Role } from "../users/entities/role.entity";
import { LoginOtpToken } from "./entities/login-otp-token.entity";
import { PasswordResetToken } from "./entities/password-reset-token.entity";
import { MailService } from "./mail.service";
import { MolTokenService } from "./mol-token.service";

describe("AuthService", () => {
  let service: AuthService;

  const mockUserRepo = {
    manager: { transaction: jest.fn() },
    findOne: jest.fn(),
    save: jest.fn(),
    update: jest.fn(),
    increment: jest.fn(),
    createQueryBuilder: jest.fn(),
  };

  const mockRoleRepo = {
    findOne: jest.fn(),
  };

  const mockOtpRepo = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    increment: jest.fn(),
  };

  const mockResetRepo = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  };

  const mockMolTokenService = {
    issue: jest.fn().mockResolvedValue("mock.mol.token"),
    authenticateMOLToken: jest.fn(),
    refresh: jest.fn(),
    revoke: jest.fn(),
    revokeAll: jest.fn(),
  };

  const mockConfigService = {
    get: jest.fn((key: string, defaultValue?: unknown) => {
      const config: Record<string, unknown> = {
        LOGIN_OTP_TTL_MINUTES: 10,
        LOGIN_OTP_MAX_ATTEMPTS: 5,
        COOKIE_DOMAIN: "localhost",
        FRONTEND_URL: "http://localhost:3000",
        MOL_TOKEN_DURATION_SECONDS: 600,
        MOL_TOKEN_ENCRYPTION_SECRET:
          "mock_encryption_secret_at_least_32_characters_long_12345",
      };
      return config[key] ?? defaultValue;
    }),
  };

  const mockMailService = {
    sendLoginOtp: jest.fn().mockResolvedValue(undefined),
    sendPasswordReset: jest.fn().mockResolvedValue(undefined),
  };

  const redis = {
    multi: jest.fn().mockReturnThis(),
    incr: jest.fn().mockReturnThis(),
    expire: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([
      [null, 1],
      [null, 1],
    ]),
  };
  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: RedisService, useValue: { getClient: () => redis } },
        { provide: AuditService, useValue: { log: jest.fn() } },
        AuthService,
        { provide: getRepositoryToken(User), useValue: mockUserRepo },
        { provide: getRepositoryToken(Role), useValue: mockRoleRepo },
        { provide: getRepositoryToken(LoginOtpToken), useValue: mockOtpRepo },
        {
          provide: getRepositoryToken(PasswordResetToken),
          useValue: mockResetRepo,
        },
        { provide: MolTokenService, useValue: mockMolTokenService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: MailService, useValue: mockMailService },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  function setup() {
    jest.clearAllMocks();
    const account = {
      id: "admin",
      email: "admin@example.org",
      passwordHash: bcrypt.hashSync("temporary", 4),
      status: "PENDING",
      mustChangePassword: true,
      temporaryPasswordExpiresAt: new Date(Date.now() + 60000),
      tokenVersion: 0,
      role: { code: "ADMIN", permissions: [] },
    };
    let token: LoginOtpToken;
    let sequence = 0;
    const query = (model: unknown) => ({
      where: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      getOne: () => (model === User ? { ...account } : { ...token }),
      getOneOrFail: () => ({ ...account }),
    });
    const db = {
      createQueryBuilder: query,
      findOneBy: (_: unknown, { id }: { id: string }) =>
        token?.id === id && !token.usedAt ? token : null,
      save: (_: unknown, values: LoginOtpToken) =>
        (token = { ...values, id: String(++sequence), attempts: 0 }),
      update: (model: unknown, _: unknown, values: object) => {
        if (model === User) Object.assign(account, values);
        else if (token) Object.assign(token, values);
      },
      increment: () => token.attempts++,
    };
    mockUserRepo.manager.transaction.mockImplementation((work) => work(db));
    mockUserRepo.createQueryBuilder.mockImplementation(() => query(User));
    return {
      account,
      login: () => service.requestLoginOtp(account.email, "temporary"),
      code: () => mockMailService.sendLoginOtp.mock.calls.at(-1)[1] as string,
    };
  }

  it("only commits the password and issues a session after the latest OTP succeeds", async () => {
    const { account, login, code } = setup();
    const first = await login();
    expect(first.nextStep).toBe("CHANGE_PASSWORD");
    expect(mockMailService.sendLoginOtp).not.toHaveBeenCalled();
    await expect(service.resendLoginOtp(first.challengeId)).rejects.toThrow();
    await expect(
      service.verifyLoginOtp(first.challengeId, "000000", "device"),
    ).rejects.toThrow();
    await expect(
      service.firstLoginPassword(first.challengeId, "temporary"),
    ).rejects.toThrow("INVALID_NEW_PASSWORD");
    const abandoned = await service.firstLoginPassword(
      first.challengeId,
      "discarded",
    );
    const retry = await login();
    await expect(
      service.verifyLoginOtp(abandoned.challengeId, code(), "device"),
    ).rejects.toThrow();
    const verify = await service.firstLoginPassword(
      retry.challengeId,
      "replacement",
    );
    expect(verify.nextStep).toBe("VERIFY_OTP");
    const resent = await service.resendLoginOtp(verify.challengeId);
    await expect(
      service.verifyLoginOtp(verify.challengeId, code(), "device"),
    ).rejects.toThrow();
    await expect(
      service.verifyLoginOtp(resent.challengeId, "000000", "device"),
    ).rejects.toThrow();
    expect(mockMolTokenService.issue).not.toHaveBeenCalled();
    expect(account.status).toBe("PENDING");
    expect(await bcrypt.compare("temporary", account.passwordHash)).toBe(true);
    const session = await service.verifyLoginOtp(
      resent.challengeId,
      code(),
      "device",
    );
    expect(session.admin).not.toHaveProperty("passwordHash");
    expect(account).toMatchObject({
      status: "ACTIVE",
      mustChangePassword: false,
      temporaryPasswordExpiresAt: null,
    });
    expect(await bcrypt.compare("replacement", account.passwordHash)).toBe(
      true,
    );
    await expect(
      service.verifyLoginOtp(resent.challengeId, code(), "device"),
    ).rejects.toThrow();
    expect(mockMolTokenService.issue).toHaveBeenCalledTimes(1);
    await expect(login()).rejects.toThrow();
    expect(
      (await service.requestLoginOtp(account.email, "replacement")).nextStep,
    ).toBe("VERIFY_OTP");
  }, 15000);

  it("rejects expired passwords even mid-flow", async () => {
    const { account, login } = setup();
    const first = await login();
    account.temporaryPasswordExpiresAt = new Date(0);
    await expect(
      service.firstLoginPassword(first.challengeId, "replacement"),
    ).rejects.toThrow();
    await expect(login()).rejects.toThrow();
  });

  it("locks an OTP after five failures", async () => {
    const { account, login, code } = setup();
    Object.assign(account, {
      status: "ACTIVE",
      mustChangePassword: false,
      temporaryPasswordExpiresAt: null,
    });
    const { challengeId } = await login();
    for (let i = 0; i < 5; i++)
      await expect(
        service.verifyLoginOtp(challengeId, "000000", "device"),
      ).rejects.toThrow();
    await expect(
      service.verifyLoginOtp(challengeId, code(), "device"),
    ).rejects.toThrow();
    await expect(service.resendLoginOtp(challengeId)).rejects.toThrow();
    expect(mockMolTokenService.issue).not.toHaveBeenCalled();
  });
});
