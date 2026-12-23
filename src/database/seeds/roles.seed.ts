import { DataSource } from "typeorm";
import {
  Permission as Codes,
  type PermissionCode,
} from "../../common/constants/permissions.constants";
import { Role, type RoleCode } from "../../modules/users/entities/role.entity";
import { Permission } from "../../modules/users/entities/permission.entity";

interface RoleDefinition {
  code: RoleCode;
  name: string;
  description: string;
  permissions: PermissionCode[];
}

export const ROLE_DEFINITIONS: RoleDefinition[] = [
  {
    code: "SUPER_ADMIN",
    name: "Super Administrator",
    description: "Full system administration",
    permissions: Object.values(Codes),
  },
  {
    code: "ADMIN",
    name: "Administrator",
    description: "Manage dealership operations",
    permissions: [
      Codes.CARS_VIEW,
      Codes.CARS_CREATE,
      Codes.CARS_UPDATE,
      Codes.CARS_DELETE,
      Codes.CARS_STATUS_UPDATE,
      Codes.CATALOG_VIEW,
      Codes.CATALOG_CREATE,
      Codes.CATALOG_UPDATE,
      Codes.CATALOG_DELETE,
      Codes.LEADS_VIEW,
      Codes.LEADS_CREATE,
      Codes.LEADS_UPDATE,
      Codes.LEADS_ASSIGN,
      Codes.LEADS_EXPORT,
      Codes.INQUIRIES_VIEW,
      Codes.INQUIRIES_CREATE,
      Codes.INQUIRIES_UPDATE,
      Codes.INQUIRIES_ASSIGN,
      Codes.CMS_VIEW,
      Codes.CMS_CREATE,
      Codes.CMS_UPDATE,
      Codes.CMS_DELETE,
      Codes.DASHBOARD_VIEW,
      Codes.REPORTS_VIEW,
      Codes.REPORTS_EXPORT,
    ],
  },
];

export async function seedRoles(dataSource: DataSource): Promise<void> {
  await dataSource.transaction(async (manager) => {
    const roles = manager.getRepository(Role);
    const permissions = new Map(
      (await manager.find(Permission)).map((p) => [p.code, p]),
    );
    for (const definition of ROLE_DEFINITIONS) {
      const role =
        (await roles.findOneBy({ code: definition.code })) ?? roles.create();
      const assigned = definition.permissions.map((code) => {
        const permission = permissions.get(code);
        if (!permission)
          throw new Error(
            "Missing permission " + code + " for role " + definition.code,
          );
        return permission;
      });
      Object.assign(role, definition, {
        permissions: assigned,
        isSystem: true,
      });
      await roles.save(role);
    }
  });
}
