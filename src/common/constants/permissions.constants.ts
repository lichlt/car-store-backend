/** Canonical admin permission codes. */
export const Permission = {
  CARS_VIEW: "cars.view",
  CARS_CREATE: "cars.create",
  CARS_UPDATE: "cars.update",
  CARS_DELETE: "cars.delete",
  CARS_STATUS_UPDATE: "cars.status.update",

  CATALOG_VIEW: "catalog.view",
  CATALOG_CREATE: "catalog.create",
  CATALOG_UPDATE: "catalog.update",
  CATALOG_DELETE: "catalog.delete",

  LEADS_VIEW: "leads.view",
  LEADS_CREATE: "leads.create",
  LEADS_UPDATE: "leads.update",
  LEADS_ASSIGN: "leads.assign",
  LEADS_EXPORT: "leads.export",

  INQUIRIES_VIEW: "inquiries.view",
  INQUIRIES_CREATE: "inquiries.create",
  INQUIRIES_UPDATE: "inquiries.update",
  INQUIRIES_ASSIGN: "inquiries.assign",

  CMS_VIEW: "cms.view",
  CMS_CREATE: "cms.create",
  CMS_UPDATE: "cms.update",
  CMS_DELETE: "cms.delete",

  DASHBOARD_VIEW: "dashboard.view",

  REPORTS_VIEW: "reports.view",
  REPORTS_EXPORT: "reports.export",

  USERS_VIEW: "users.view",
  USERS_CREATE: "users.create",
  USERS_UPDATE: "users.update",
  USERS_DELETE: "users.delete",

  USERS_ASSIGN_ROLE: "users.assign_role",

  ROLES_VIEW: "roles.view",

  AUDIT_VIEW: "audit.view",
} as const;

export type PermissionCode = (typeof Permission)[keyof typeof Permission];
