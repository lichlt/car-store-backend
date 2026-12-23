const { NestFactory } = require("@nestjs/core");
const { writeFileSync } = require("node:fs");
const { createOpenApiDocument } = require("../dist/openapi");

// Preview scans the application graph without starting providers or opening DB connections.
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgres://localhost/openapi";
const { AppModule } = require("../dist/app.module");

async function exportOpenApi() {
  const app = await NestFactory.create(AppModule, {
    preview: true,
    logger: false,
  });
  try {
    app.setGlobalPrefix("api");
    const document = createOpenApiDocument(app);
    writeFileSync("swagger.json", JSON.stringify(document, null, 2) + "\n");
    console.log("Generated swagger.json");
  } finally {
    await app.close();
  }
}

exportOpenApi().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
