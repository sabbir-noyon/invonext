import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  constructor(private readonly adapter: HttpAdapterHost) {}

  catch(error: unknown, context: ArgumentsHost): void {
    const status =
      error instanceof HttpException
        ? error.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const message =
      status === HttpStatus.NOT_FOUND
        ? "Resource not found."
        : status >= 500
          ? "Service error."
          : "Request rejected.";
    const response = context.switchToHttp().getResponse();
    const { httpAdapter } = this.adapter;
    httpAdapter.setHeader(response, "Cache-Control", "no-store");
    httpAdapter.reply(response, { error: { status, message } }, status);
  }
}
