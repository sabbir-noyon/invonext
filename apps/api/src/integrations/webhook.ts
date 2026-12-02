import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import {
  BadRequestException,
  ConflictException,
  Controller,
  ForbiddenException,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  PayloadTooLargeException,
  Post,
  Req,
  SetMetadata,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnsupportedMediaTypeResponse,
} from "@nestjs/swagger";
import { Database } from "../database.js";
import { purchaseTransaction } from "../phase-two.js";
import {
  isIdentityContentEncoding,
  isJsonContentType,
  matchesPartnerSignature,
  maxPartnerBodyBytes,
  maxPartnerLines,
  maxPartnerQuantity,
  maxPartnerTokenLength,
  normalizePartnerUuid,
  partnerTokenPattern,
  readPartnerJson,
  readPartnerOrder,
  signWebhook,
} from "./contract.js";
import { openConnectorSecret } from "./credentials.js";

export const WEBHOOK_MACHINE = "invonext.webhook.machine";
const maxRequestsPerMinute = 240;
const eventIdHeader = "x-invonext-event-id";
const timestampHeader = "x-invonext-timestamp";
const signatureHeader = "x-invonext-signature";

type WebhookRequest = IncomingMessage & { body?: unknown };
type Connector = { id: string; organizationId: string; secretBox: string };
const tokenSchema = {
  type: "string",
  maxLength: maxPartnerTokenLength,
  pattern: partnerTokenPattern.source,
};

function authorize(
  connector: Connector,
  eventId: string,
  timestamp: string,
  raw: Buffer,
  signature: string,
): void {
  let expected: string;
  try {
    const secret = openConnectorSecret(connector.secretBox, connector.id);
    try {
      expected = signWebhook(secret, connector.id, eventId, timestamp, raw);
    } finally {
      secret.fill(0);
    }
  } catch {
    throw new UnauthorizedException();
  }
  if (!matchesPartnerSignature(expected, signature)) {
    throw new UnauthorizedException();
  }
}

function readOrder(raw: Buffer) {
  try {
    return readPartnerOrder(readPartnerJson(raw));
  } catch {
    throw new BadRequestException("Invalid partner order.");
  }
}

@ApiTags("Partner webhooks")
@Controller("webhooks")
export class WebhookController {
  private windowEnd = 0;
  private attempts = 0;

  constructor(private readonly db: Database) {}

  private limitRequests(): void {
    const now = performance.now();
    if (now >= this.windowEnd) {
      this.windowEnd = now + 60_000;
      this.attempts = 0;
    }
    if (this.attempts >= maxRequestsPerMinute) {
      throw new HttpException(
        "Too many webhook requests.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.attempts += 1;
  }

  @Post(":connectorId")
  @SetMetadata(WEBHOOK_MACHINE, true)
  @Header("Cache-Control", "no-store")
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiParam({ name: "connectorId", schema: { type: "string", format: "uuid" } })
  @ApiHeader({ name: eventIdHeader, required: true, schema: tokenSchema })
  @ApiHeader({
    name: timestampHeader,
    required: true,
    description: "Unix timestamp in seconds.",
    schema: { type: "string" },
  })
  @ApiHeader({
    name: signatureHeader,
    required: true,
    description:
      "Hex HMAC-SHA256 over the signed prefix and exact request bytes.",
    schema: { type: "string", pattern: "^[A-Fa-f0-9]{64}$" },
  })
  @ApiBody({
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["externalOrderId", "lines"],
      properties: {
        externalOrderId: tokenSchema,
        lines: {
          type: "array",
          minItems: 1,
          maxItems: maxPartnerLines,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["externalSku", "quantity"],
            properties: {
              externalSku: tokenSchema,
              quantity: {
                type: "integer",
                minimum: 1,
                maximum: maxPartnerQuantity,
              },
            },
          },
        },
      },
    },
  })
  @ApiAcceptedResponse({
    description: "The event and dispatch intent were durably accepted.",
    schema: {
      type: "object",
      required: ["id", "status"],
      properties: {
        id: { type: "string", format: "uuid" },
        status: { type: "string", enum: ["accepted"] },
      },
    },
  })
  @ApiBadRequestResponse({
    description: "Invalid event identifier or payload.",
  })
  @ApiUnauthorizedResponse({
    description:
      "The connector, timestamp or signature could not be authorized.",
  })
  @ApiForbiddenResponse({
    description: "Browser sessions cannot use this endpoint.",
  })
  @ApiConflictResponse({
    description: "This event identifier is already bound to different bytes.",
  })
  @ApiPayloadTooLargeResponse({ description: "The raw body exceeds 32 KiB." })
  @ApiUnsupportedMediaTypeResponse({ description: "The request must be JSON." })
  @ApiTooManyRequestsResponse({
    description: "The webhook request budget has been reached.",
  })
  @ApiServiceUnavailableResponse({
    description: "Acceptance did not complete. Retry the signed event.",
  })
  async accept(
    @Param("connectorId") id: unknown,
    @Req() request: WebhookRequest,
  ) {
    if (
      request.headers.origin !== undefined ||
      request.headers.cookie !== undefined
    ) {
      throw new ForbiddenException();
    }
    this.limitRequests();
    const connectorId = normalizePartnerUuid(id);
    const raw = request.body;
    const eventId = request.headers[eventIdHeader];
    const timestamp = request.headers[timestampHeader];
    const signature = request.headers[signatureHeader];
    if (
      !connectorId ||
      typeof eventId !== "string" ||
      !partnerTokenPattern.test(eventId)
    ) {
      throw new BadRequestException("Invalid partner identity.");
    }
    if (
      !isJsonContentType(request.headers["content-type"]) ||
      !isIdentityContentEncoding(request.headers["content-encoding"])
    ) {
      throw new UnsupportedMediaTypeException();
    }
    if (!Buffer.isBuffer(raw) || raw.length === 0) {
      throw new BadRequestException("An exact webhook body is required.");
    }
    if (raw.length > maxPartnerBodyBytes) {
      throw new PayloadTooLargeException();
    }
    if (
      typeof timestamp !== "string" ||
      !/^[1-9][0-9]{0,10}$/.test(timestamp) ||
      typeof signature !== "string" ||
      !/^[A-Fa-f0-9]{64}$/.test(signature)
    ) {
      throw new UnauthorizedException();
    }
    const age = Math.floor(Date.now() / 1_000) - Number(timestamp);
    if (age > 300 || age < -30) {
      throw new UnauthorizedException();
    }

    return purchaseTransaction(this.db, async (tx) => {
      const [connector] = await tx.$queryRaw<Connector[]>`
        SELECT id, organization_id AS "organizationId", secret_box AS "secretBox"
        FROM integration_connectors
        WHERE id = ${connectorId}::uuid AND active = true
        FOR SHARE
      `;
      if (!connector) {
        throw new UnauthorizedException();
      }
      authorize(connector, eventId, timestamp, raw, signature);
      const payload = readOrder(raw);
      const { organizationId } = connector;
      const fingerprint = createHash("sha256").update(raw).digest("hex");
      const lockKey = `invonext.inbound-event:${organizationId}:${connectorId}:${eventId}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
      const previous = await tx.inboundEvent.findFirst({
        where: { organizationId, connectorId, externalEventId: eventId },
        select: { id: true, fingerprint: true },
      });
      if (previous) {
        if (previous.fingerprint !== fingerprint) {
          throw new ConflictException();
        }
        return { id: previous.id, status: "accepted" as const };
      }
      const event = await tx.inboundEvent.create({
        data: {
          organizationId,
          connectorId,
          externalEventId: eventId,
          externalOrderId: payload.externalOrderId,
          fingerprint,
          payload,
        },
        select: { id: true },
      });
      await tx.outboxEvent.create({
        data: {
          organizationId,
          connectorId,
          inboundEventId: event.id,
          kind: "PROCESS",
        },
      });
      await tx.auditRecord.create({
        data: {
          organizationId,
          actorConnectorId: connectorId,
          action: "integration.receive",
          entityType: "inbound_event",
          entityId: event.id,
        },
      });
      return { id: event.id, status: "accepted" as const };
    });
  }
}
