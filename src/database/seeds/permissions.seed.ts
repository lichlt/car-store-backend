import { Permission as Codes, type PermissionCode } from "../../common/constants/permissions.constants";
import { DataSource } from 'typeorm';
import { Permission } from '../../modules/users/entities/permission.entity';

export interface PermissionDefinition {
  code: PermissionCode;
  module: string;
  action: string;
  description: string;
}

export const ALL_PERMISSIONS: PermissionDefinition[] = [
  // Cars
  { code: Codes.CARS_VIEW,          module: 'cars',      action: 'view',          description: 'View car listings' },
  { code: Codes.CARS_CREATE,        module: 'cars',      action: 'create',        description: 'Create new car listings' },
  { code: Codes.CARS_UPDATE,        module: 'cars',      action: 'update',        description: 'Update existing car listings' },
  { code: Codes.CARS_DELETE,        module: 'cars',      action: 'delete',        description: 'Delete car listings' },
  { code: Codes.CARS_STATUS_UPDATE, module: 'cars',      action: 'status.update', description: 'Change car listing status' },

  // Catalog
  { code: Codes.CATALOG_VIEW,   module: 'catalog', action: 'view',   description: 'View brands and models' },
  { code: Codes.CATALOG_CREATE, module: 'catalog', action: 'create', description: 'Create brands and models' },
  { code: Codes.CATALOG_UPDATE, module: 'catalog', action: 'update', description: 'Update brands and models' },
  { code: Codes.CATALOG_DELETE, module: 'catalog', action: 'delete', description: 'Delete brands and models' },

  // Leads
  { code: Codes.LEADS_VIEW,   module: 'leads', action: 'view',   description: 'View buy-my-car leads' },
  { code: Codes.LEADS_CREATE, module: 'leads', action: 'create', description: 'Create leads' },
  { code: Codes.LEADS_UPDATE, module: 'leads', action: 'update', description: 'Update leads' },
  { code: Codes.LEADS_ASSIGN, module: 'leads', action: 'assign', description: 'Assign leads to staff' },
  { code: Codes.LEADS_EXPORT, module: 'leads', action: 'export', description: 'Export leads to CSV/Excel' },

  // Inquiries
  { code: Codes.INQUIRIES_VIEW,   module: 'inquiries', action: 'view',   description: 'View customer inquiries' },
  { code: Codes.INQUIRIES_CREATE, module: 'inquiries', action: 'create', description: 'Create inquiries' },
  { code: Codes.INQUIRIES_UPDATE, module: 'inquiries', action: 'update', description: 'Update inquiries' },
  { code: Codes.INQUIRIES_ASSIGN, module: 'inquiries', action: 'assign', description: 'Assign inquiries to staff' },

  // CMS
  { code: Codes.CMS_VIEW,   module: 'cms', action: 'view',   description: 'View CMS content' },
  { code: Codes.CMS_CREATE, module: 'cms', action: 'create', description: 'Create CMS content' },
  { code: Codes.CMS_UPDATE, module: 'cms', action: 'update', description: 'Update CMS content' },
  { code: Codes.CMS_DELETE, module: 'cms', action: 'delete', description: 'Delete CMS content' },

  // Dashboard
  { code: Codes.DASHBOARD_VIEW, module: 'dashboard', action: 'view', description: 'Access the admin dashboard' },

  // Reports
  { code: Codes.REPORTS_VIEW,   module: 'reports', action: 'view',   description: 'View reports and analytics' },
  { code: Codes.REPORTS_EXPORT, module: 'reports', action: 'export', description: 'Export reports' },

  // Users
  { code: Codes.USERS_VIEW,   module: 'users', action: 'view',   description: 'View system users' },
  { code: Codes.USERS_CREATE, module: 'users', action: 'create', description: 'Create system users' },
  { code: Codes.USERS_UPDATE, module: 'users', action: 'update', description: 'Update system users' },
  { code: Codes.USERS_DELETE, module: 'users', action: 'delete', description: 'Delete system users' },

  { code: Codes.USERS_ASSIGN_ROLE, module: 'users', action: 'assign_role', description: 'Assign admin roles' },

  // Roles
  { code: Codes.ROLES_VIEW, module: 'roles', action: 'view', description: 'View roles and permissions' },

  // Audit
  { code: Codes.AUDIT_VIEW, module: 'audit', action: 'view', description: 'View activity audit logs' },
];

/**
 * Upserts all permissions into the database.
 * On conflict on `code`, updates the description only.
 */
export async function seedPermissions(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(Permission);

  for (const def of ALL_PERMISSIONS) {
    await repo
      .createQueryBuilder()
      .insert()
      .into(Permission)
      .values(def)
      .orUpdate(['description'], ['code'])
      .execute();
  }

  console.log(`✅ Seeded ${ALL_PERMISSIONS.length} permissions`);
}
