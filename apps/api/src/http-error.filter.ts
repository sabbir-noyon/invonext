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
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: "Send the request as JSON.",
  [HttpStatus.TOO_MANY_REQUESTS]: "Too many requests. Try again shortly.",
};

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  constructor(private readonly adapter: HttpAdapterHost) {}

  catch(error: unknown, context: ArgumentsHost): void {
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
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
