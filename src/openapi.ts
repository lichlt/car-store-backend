import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Permission } from "./common/constants/permissions.constants";

export function createOpenApiDocument(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle("Carstore Admin API")
    .setDescription("REST API for Carstore Admin Dashboard")
    .setVersion("1.0")
    .addApiKey(
      { type: "apiKey", name: "Authorization", in: "header" },
      "bearer",
    )
    .addCookieAuth(
      "MOLToken",
      { type: "apiKey", in: "cookie", name: "MOLToken" },
      "MOLToken",
    )
    .build();
  const document = SwaggerModule.createDocument(app, config);
  const permissionSchema = {
    type: "string",
    enum: Object.values(Permission),
    "x-enumNames": Object.keys(Permission),
  };
  document.components ??= {};
  document.components.schemas ??= {};
  document.components.schemas.PermissionCode = permissionSchema;
  document.components.schemas.ApiErrorResponse = {
    type: "object",
    required: ["error"],
    properties: {
      requestId: { type: "string" },
      error: {
        type: "object",
        required: ["code", "message", "details"],
        properties: {
          code: { type: "string" },
          message: { type: "string" },
          details: { type: "array", items: { type: "string" } },
        },
      },
    },
  };

  const ids = new Set<string>();
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of [
      "get",
      "post",
      "put",
      "patch",
      "delete",
      "head",
      "options",
      "trace",
    ] as const) {
      const operation = item[method];
      if (!operation) continue;
      operation.responses.default ??= {
        description: "API error",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiErrorResponse" },
          },
        },
      };
      // Nest assigns the same operation ID to aliases of a single handler.
      if (operation.operationId) {
        if (ids.has(operation.operationId)) {
          operation.operationId += path.replace(/\W+/g, "_");
        }
        ids.add(operation.operationId);
      }
      // Match ResponseTransformInterceptor, including void handlers and HTTP 204.
      for (const [status, response] of Object.entries(operation.responses)) {
        if (!response || !status.startsWith("2") || "$ref" in response)
          continue;
        if (status === "204") {
          delete response.content;
          continue;
        }
        const json = response.content?.["application/json"];
        if (response.content && !json) continue;
        const data = json?.schema;
        response.content = {
          ...response.content,
          "application/json": {
            schema: {
              type: "object",
              ...(data && { required: ["data"] }),
              properties: {
                requestId: { type: "string" },
                ...(data && { data }),
              },
            },
          },
        };
      }
    }
  }
  return document;
}
