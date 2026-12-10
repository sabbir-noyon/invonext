import "reflect-metadata";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type DynamicModule, Module } from "@nestjs/common";
import { HttpAdapterHost, NestFactory } from "@nestjs/core";
import {
  ExpressAdapter,
  type NestExpressApplication,
} from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AuthModule } from "./auth/index.js";
import { AdminModule } from "./admin/index.js";
import { BusinessModule } from "./business/index.js";
import {
  apiHost,
  ConfigurationError,
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
} from "./config.js";
import { DatabaseModule } from "./database.js";
import { HealthController } from "./health.controller.js";
import { apiConfig, HealthService } from "./health.service.js";
import { HttpErrorFilter } from "./http-error.filter.js";
import {
  isJsonContentType,
  maxPartnerBodyBytes,
} from "./integrations/contract.js";
import { requestDiagnostics } from "./integrations/diagnostics.js";
import { WebhookController } from "./integrations/webhook.js";
import { IntegrationRecoveryController } from "./integrations/recovery.js";
import { IntegrationVisibilityController } from "./integrations/visibility.js";
import { InventoryModule } from "./inventory/index.js";
import { MutationOriginGuard } from "./mutation-origin.guard.js";
import { OperationsController } from "./operations.controller.js";
import { PurchaseModule } from "./purchasing/index.js";
import { ReconciliationController } from "./reconciliation/reconciliation.controller.js";
import { SalesModule } from "./sales/index.js";

@Module({})
class ApiModule {
  static configure(config: ReturnType<typeof readApiConfig>): DynamicModule {
    return {
      module: ApiModule,
      imports: [
        DatabaseModule.configure(config.databaseUrl),
        AuthModule,
        AdminModule,
        BusinessModule,
        PurchaseModule,
        InventoryModule,
        SalesModule,
      ],
      controllers: [
        HealthController,
        WebhookController,
        IntegrationVisibilityController,
        IntegrationRecoveryController,
        ReconciliationController,
        OperationsController,
      ],
      providers: [HealthService, { provide: apiConfig, useValue: config }],
    };
  }
}

async function bootstrap(): Promise<void> {
  const config = readApiConfig();
  const appOrigin = readAppOrigin();
  if (appOrigin.startsWith("http:")) readLocalMigrationUrl();
  const adapter = new ExpressAdapter();
  adapter.getInstance().disable("x-powered-by");
  const app = await NestFactory.create<NestExpressApplication>(
    ApiModule.configure(config),
    adapter,
    {
      abortOnError: false,
      logger: false,
    },
  );

  try {
    app.setGlobalPrefix("api/v1");
    app.use((_request: unknown, response: ServerResponse, next: () => void) => {
      response.setHeader("Cache-Control", "no-store");
      next();
    });
    app.use(requestDiagnostics);
    app.useBodyParser("raw", {
      limit: maxPartnerBodyBytes,
      inflate: false,
      type: (request: IncomingMessage) =>
        request.method === "POST" &&
        /^\/api\/v1\/webhooks\/[^/?]+\/?(?:\?|$)/i.test(request.url ?? "") &&
        isJsonContentType(request.headers["content-type"]),
    });
    app.useGlobalGuards(new MutationOriginGuard(appOrigin));
    app.useGlobalFilters(new HttpErrorFilter(app.get(HttpAdapterHost)));
    app.enableShutdownHooks(["SIGINT", "SIGTERM"]);

    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle("InvoNext API")
        .setVersion("1")
        .addCookieAuth(
          appOrigin.startsWith("https:")
            ? "__Host-invonext_session"
            : "invonext_session",
          { type: "apiKey", in: "cookie" },
          "session",
        )
        .build(),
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
  process.exit(1);
});
