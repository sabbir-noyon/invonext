import {
  ForbiddenException,
  UnsupportedMediaTypeException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";

type MutationRequest = {
  method: string;
  headers: { origin?: string; "content-type"?: string };
};

export class MutationOriginGuard implements CanActivate {
  constructor(private readonly appOrigin: string) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<MutationRequest>();
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;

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
