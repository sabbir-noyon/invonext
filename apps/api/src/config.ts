export const apiHost = "127.0.0.1";

export class ConfigurationError extends Error {}

export function readAppOrigin(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const url = new URL(env.APP_ORIGIN ?? "http://127.0.0.1:3320");
    const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
    if (
      (url.protocol === "https:" || (url.protocol === "http:" && loopback)) &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    ) {
      return url.origin;
    }
  } catch {
    // Report only the variable name.
  }
  throw new ConfigurationError(
    "APP_ORIGIN must be an HTTPS origin or a loopback HTTP origin.",
  );
}

function connectionUrl(
  env: NodeJS.ProcessEnv,
  name: string,
  protocols: readonly string[],
): string {
  const value = env[name];
  try {
    const url = new URL(value ?? "");
    if (protocols.includes(url.protocol) && url.hostname.length > 0) {
      return url.href;
    }
  } catch {
    // Report only the variable name.
  }
  throw new ConfigurationError(`${name} must be a valid connection URL.`);
}

export function readApiConfig(env: NodeJS.ProcessEnv = process.env) {
  const value = env.API_PORT ?? "3321";
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65_535) {
    throw new ConfigurationError(
      "API_PORT must be an integer from 1 to 65535.",
    );
  }

  return {
    port,
    databaseUrl: connectionUrl(env, "DATABASE_URL", [
      "postgresql:",
      "postgres:",
    ]),
    redisUrl: connectionUrl(env, "REDIS_URL", ["redis:", "rediss:"]),
  };
}

export function readQueueConfig(env: NodeJS.ProcessEnv = process.env) {
  const prefix = env.BULLMQ_PREFIX ?? "invonext-p02";
  if (!/^[a-z0-9-]{1,40}$/.test(prefix)) {
    throw new ConfigurationError(
      "BULLMQ_PREFIX must contain 1 to 40 lowercase letters, digits or hyphens.",
    );
  }
  return {
    prefix,
    redisUrl: connectionUrl(env, "REDIS_URL", ["redis:", "rediss:"]),
  };
}

export function readLocalMigrationUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const url = new URL(
    connectionUrl(env, "DATABASE_URL", ["postgresql:", "postgres:"]),
  );
  if (
    url.hostname !== "127.0.0.1" ||
    url.port !== "55432" ||
    url.pathname !== "/invonext_p02" ||
    url.search ||
    url.hash
  ) {
    throw new ConfigurationError(
      "Local migrations require database invonext_p02 on 127.0.0.1:55432 without URL options.",
    );
  }
  return url.href;
}
