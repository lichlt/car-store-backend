import { readdirSync } from "fs";
import { join } from "path";
import { ExecutionContext } from "@nestjs/common";
import { METHOD_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY, PERMISSIONS_KEY } from "../constants/app.constants";
import { Permission } from "../constants/permissions.constants";
import { RequirePermissions } from "../decorators/permissions.decorator";
import { PermissionsGuard } from "./permissions.guard";

class Example {
  @RequirePermissions(Permission.USERS_CREATE, Permission.USERS_ASSIGN_ROLE)
  create() {}
  missingPolicy() {}
}

describe("PermissionsGuard", () => {
  const reflector = new Reflector();
  const guard = new PermissionsGuard(reflector);
  function check(handler: Function, permissions: string[]) {
    const context = {
      getHandler: () => handler,
      getClass: () => Example,
      switchToHttp: () => ({ getRequest: () => ({ user: { permissions } }) }),
    } as unknown as ExecutionContext;
    return guard.canActivate(context);
  }
  it("requires every declared permission and rejects an unclassified endpoint", () => {
    expect(() => check(Example.prototype.missingPolicy, [])).toThrow();
    expect(() =>
      check(Example.prototype.create, [Permission.USERS_CREATE]),
    ).toThrow();
    expect(
      check(Example.prototype.create, [
        Permission.USERS_CREATE,
        Permission.USERS_ASSIGN_ROLE,
      ]),
    ).toBe(true);
  });
  const modules = join(__dirname, "../../modules");
  const personal = [
    "refresh",
    "logoutAll",
    "getProfile",
    "updateProfile",
    "changePassword",
  ];
  for (const folder of readdirSync(modules, { withFileTypes: true }).filter(
    (d) => d.isDirectory(),
  )) {
    const dir = join(modules, folder.name);
    for (const file of readdirSync(dir).filter((f) =>
      f.endsWith(".controller.ts"),
    )) {
      for (const controller of Object.values(
        require(join(dir, file)),
      ) as Function[]) {
        if (!controller.prototype) continue;
        for (const name of Object.getOwnPropertyNames(controller.prototype)) {
          const handler = controller.prototype[name];
          if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined)
            continue;
          it(
            controller.name + "." + name + " declares its access policy",
            () => {
              const targets = [handler, controller];
              if (reflector.getAllAndOverride(IS_PUBLIC_KEY, targets)) return;
              const required = reflector.getAllAndOverride<string[]>(
                PERMISSIONS_KEY,
                targets,
              );
              if (
                controller.name === "AuthController" &&
                personal.includes(name)
              )
                expect(required).toEqual([]);
              else expect(required?.length).toBeGreaterThan(0);
            },
          );
        }
      }
    }
  }
});
