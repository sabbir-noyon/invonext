import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import {
  InsufficientStockException,
  insufficientStockMessage,
} from "./sales/common.js";

const clientMessages: Readonly<Partial<Record<number, string>>> = {
  [HttpStatus.BAD_REQUEST]: "Invalid request. Check the submitted fields.",
  [HttpStatus.UNAUTHORIZED]:
    "Sign-in is required or the credentials were rejected.",
  [HttpStatus.FORBIDDEN]: "This operation is not permitted.",
  [HttpStatus.NOT_FOUND]: "Resource not found.",
  [HttpStatus.CONFLICT]:
    "The request conflicts with an existing record or its current state.",
  [HttpStatus.PAYLOAD_TOO_LARGE]: "The request body is too large.",
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: "Send the request as JSON.",
  [HttpStatus.TOO_MANY_REQUESTS]: "Too many requests. Try again shortly.",
};

function parserStatus(error: unknown): number {
  if (error && typeof error === "object" && "type" in error) {
    if (error.type === "entity.too.large") return HttpStatus.PAYLOAD_TOO_LARGE;
    if (error.type === "encoding.unsupported")
      return HttpStatus.UNSUPPORTED_MEDIA_TYPE;
  }
  return HttpStatus.INTERNAL_SERVER_ERROR;
}

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  constructor(private readonly adapter: HttpAdapterHost) {}

  catch(error: unknown, context: ArgumentsHost): void {
    const status =
      error instanceof HttpException ? error.getStatus() : parserStatus(error);
    const message =
      error instanceof InsufficientStockException
        ? insufficientStockMessage
        : (clientMessages[status] ??
          (status >= 500 ? "Service error." : "Request rejected."));
    const response = context.switchToHttp().getResponse();
    const { httpAdapter } = this.adapter;
    httpAdapter.setHeader(response, "Cache-Control", "no-store");
    httpAdapter.reply(response, { error: { status, message } }, status);
  }
}
