import {
  ForbiddenException,
  UnsupportedMediaTypeException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { WEBHOOK_MACHINE } from "./integrations/webhook.js";

type MutationRequest = {
  method: string;
  headers: { origin?: string; "content-type"?: string };
};

export class MutationOriginGuard implements CanActivate {
  constructor(private readonly appOrigin: string) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<MutationRequest>();
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
    // Only the explicitly marked HMAC-authenticated handler has a machine boundary.
    if (Reflect.getMetadata(WEBHOOK_MACHINE, context.getHandler()) === true)
      return true;

    if (request.headers.origin !== this.appOrigin)
      throw new ForbiddenException();
    const type = request.headers["content-type"]
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (type !== "application/json") throw new UnsupportedMediaTypeException();
    return true;
  }
}
