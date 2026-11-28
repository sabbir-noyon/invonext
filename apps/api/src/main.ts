import "reflect-metadata";
import { type DynamicModule, Module } from "@nestjs/common";
import { HttpAdapterHost, NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { apiHost, ConfigurationError, readApiConfig } from "./config.js";
import { HealthController } from "./health.controller.js";
import { apiConfig, HealthService } from "./health.service.js";
import { HttpErrorFilter } from "./http-error.filter.js";

@Module({})
class ApiModule {
  static configure(config: ReturnType<typeof readApiConfig>): DynamicModule {
    return {
      module: ApiModule,
      controllers: [HealthController],
      providers: [HealthService, { provide: apiConfig, useValue: config }],
    };
  }
}

async function bootstrap(): Promise<void> {
  const config = readApiConfig();
  const adapter = new ExpressAdapter();
  adapter.getInstance().disable("x-powered-by");
  const app = await NestFactory.create(ApiModule.configure(config), adapter, {
    abortOnError: false,
    logger: false,
  });

  try {
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new HttpErrorFilter(app.get(HttpAdapterHost)));
    app.enableShutdownHooks(["SIGINT", "SIGTERM"]);

    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle("InvoNext API").setVersion("1").build(),
    );
    SwaggerModule.setup("api/v1/openapi", app, document, {
      jsonDocumentUrl: "/api/v1/openapi.json",
      raw: ["json"],
      ui: false,
    });

    await app.listen(config.port, apiHost);
    console.log(
      `InvoNext API listening at http://${apiHost}:${config.port}/api/v1`,
    );
  } catch (error) {
    await app.close();
    throw error;
  }
}

bootstrap().catch((error: unknown) => {
  console.error(
    error instanceof ConfigurationError
      ? error.message
      : "InvoNext API could not start.",
  );
  process.exitCode = 1;
});
