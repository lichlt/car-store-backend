import { MailService } from "../auth/mail.service";
import { ILike, IsNull, Repository } from "typeorm";
import { AuditService } from "../audit/audit.service";
import { Permission } from "./entities/permission.entity";
import { Role } from "./entities/role.entity";
import { User, UserStatus } from "./entities/user.entity";
import { UsersService } from "./users.service";

it("searches phone numbers within the requested role and account status", async () => {
  const findAndCount = jest.fn().mockResolvedValue([[], 0]);
  const service = new UsersService(
    { findAndCount } as unknown as Repository<User>,
    {} as Repository<Role>,
    {} as Repository<Permission>,
    {} as AuditService,
    {} as MailService,
  );
  await service.findAll({
    search: "9012",
    status: UserStatus.ACTIVE,
    roleId: "role-1",
    page: 2,
    limit: 10,
  });
  expect(findAndCount).toHaveBeenCalledWith(
    expect.objectContaining({
      skip: 10,
      take: 10,
      where: expect.arrayContaining([
        {
          phone: ILike("%9012%"),
          deletedAt: IsNull(),
          status: UserStatus.ACTIVE,
          role: { id: "role-1" },
        },
      ]),
    }),
  );
});
