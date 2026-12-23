import { UnauthorizedException } from "@nestjs/common";
import type { User } from "../users/entities/user.entity";

export function resolveAdminAuthorization(user: User) {
  const role = user.role;
  if (!role || !["ADMIN", "SUPER_ADMIN"].includes(role.code)) {
    throw new UnauthorizedException("Invalid admin role");
  }
  return {
    roleCode: role.code,
    permissions: role.permissions.map((p) => p.code),
  };
}
