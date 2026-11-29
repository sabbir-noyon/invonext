import { createHash, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { readAppOrigin } from "../config.js";

const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
export const sessionLifetimeMs = 8 * 60 * 60 * 1_000;

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function tokenDigest(token: string): string {
  return createHash("sha256").update(token, "ascii").digest("hex");
}

@Injectable()
export class SessionCookie {
  private readonly secure = new URL(readAppOrigin()).protocol === "https:";
  private readonly name = this.secure
    ? "__Host-invonext_session"
    : "invonext_session";

  read(header: string | undefined): string | undefined {
    let token: string | undefined;
    for (const entry of header?.split(";") ?? []) {
      const equals = entry.indexOf("=");
      if (equals < 0 || entry.slice(0, equals).trim() !== this.name) {
        continue;
      }
      const value = entry.slice(equals + 1).trim();
      if (token !== undefined || !tokenFormat.test(value)) {
        return undefined;
      }
      token = value;
    }
    return token;
  }

  header(token: string, expiresAt: Date): string {
    const maxAge = Math.max(
      0,
      Math.floor((expiresAt.getTime() - Date.now()) / 1_000),
    );
    return this.serialize(token, maxAge, expiresAt);
  }

  clear(): string {
    return this.serialize("", 0, new Date(0));
  }

  private serialize(value: string, maxAge: number, expiresAt: Date): string {
    return [
      `${this.name}=${value}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${maxAge}`,
      `Expires=${expiresAt.toUTCString()}`,
      ...(this.secure ? ["Secure"] : []),
    ].join("; ");
  }
}
