import { Controller, Get, Header, HttpStatus, Res } from "@nestjs/common";
import {
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import { HealthService } from "./health.service.js";
import type { Readiness } from "./readiness.js";

const readinessChecks = {
  type: "object",
  required: ["database", "redis"],
  properties: {
    database: { type: "string", enum: ["up", "down"] },
    redis: { type: "string", enum: ["up", "down"] },
  },
};

@ApiTags("Health")
@Controller("health")
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get("live")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({
    description: "The API process is alive.",
    schema: {
      type: "object",
      required: ["status"],
      properties: { status: { enum: ["live"] } },
    },
  })
  live() {
    return { status: "live" };
  }

  @Get("ready")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({
    description: "PostgreSQL has the foundation migration and Redis responds.",
    schema: {
      type: "object",
      required: ["status", "checks"],
      properties: {
        status: { type: "string", enum: ["ready"] },
        checks: readinessChecks,
      },
    },
  })
  @ApiServiceUnavailableResponse({
    description: "At least one dependency is unavailable.",
    schema: {
      type: "object",
      required: ["status", "checks"],
      properties: {
        status: { type: "string", enum: ["unavailable"] },
        checks: readinessChecks,
      },
    },
  })
  async ready(
    @Res({ passthrough: true }) response: { status(code: number): unknown },
  ): Promise<Readiness> {
    const result = await this.health.readiness();
    response.status(
      result.status === "ready"
        ? HttpStatus.OK
        : HttpStatus.SERVICE_UNAVAILABLE,
    );
    return result;
  }
}
