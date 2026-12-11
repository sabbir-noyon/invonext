import console from "node:console";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:https";
import process from "node:process";
import { URL } from "node:url";

const loopback = "127.0.0.1";
const port = 3443;
const authority = `${loopback}:${port}`;
const hopHeaders = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];
const clientIdentity = new Set([
  "forwarded",
  "x-real-ip",
  "x-client-ip",
  "true-client-ip",
  "cf-connecting-ip",
]);

function endToEnd(headers) {
  const nominated = (headers.connection ?? "").toLowerCase().split(",");
  const removed = new Set([
    ...hopHeaders,
    ...nominated.map((name) => name.trim()),
  ]);
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) =>
        !removed.has(name) &&
        !clientIdentity.has(name) &&
        !name.startsWith("x-forwarded-"),
    ),
  );
}

function securityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "same-origin");
  response.setHeader(
    "Content-Security-Policy",
    "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  );
  response.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
}

function respond(response, status) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, { "Cache-Control": "no-store" });
  response.end();
}

function forward(request, response) {
  securityHeaders(response);
  const path = request.url ?? "";
  if (
    request.headers.host !== authority ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\")
  ) {
    respond(response, 400);
    return;
  }
  const upstream = httpRequest({
    hostname: loopback,
    port: 3320,
    method: request.method,
    path,
    headers: {
      ...endToEnd(request.headers),
      host: authority,
      "x-forwarded-proto": "https",
      "x-forwarded-host": authority,
      "x-forwarded-port": String(port),
    },
  });
  upstream.setTimeout(30_000, () => upstream.destroy());
  upstream.on("error", () => respond(response, 502));
  upstream.on("response", (result) => {
    for (const [name, value] of Object.entries(endToEnd(result.headers))) {
      if (value !== undefined) response.setHeader(name, value);
    }
    securityHeaders(response);
    if (
      !path.startsWith("/_next/static/") ||
      response.hasHeader("set-cookie")
    ) {
      response.setHeader("Cache-Control", "private, no-store");
    }
    response.statusCode = result.statusCode ?? 502;
    result.on("error", () => response.destroy());
    result.pipe(response);
  });
  request.on("error", () => upstream.destroy());
  response.on("close", () => {
    if (!response.writableEnded) upstream.destroy();
  });
  request.pipe(upstream);
}

const [certificate, key, ...extra] = process.argv.slice(2);

if (!certificate || !key || extra.length) {
  console.error(
    "Usage: node infra/release/local-https.mjs <certificate.pem> <key.pem>",
  );
  process.exit(1);
}

try {
  const { rewrites } = JSON.parse(
    readFileSync(
      new URL("../../apps/web/.next/routes-manifest.json", import.meta.url),
      "utf8",
    ),
  );
  if (
    rewrites?.beforeFiles?.length !== 0 ||
    rewrites?.fallback?.length !== 0 ||
    rewrites?.afterFiles?.length !== 1 ||
    rewrites.afterFiles[0].source !== "/api/v1/:path*" ||
    rewrites.afterFiles[0].destination !== "http://127.0.0.1:3321/api/v1/:path*"
  ) {
    throw new Error("A loopback portal build is required.");
  }
  const server = createServer(
    {
      cert: readFileSync(certificate),
      key: readFileSync(key),
      minVersion: "TLSv1.2",
      headersTimeout: 10_000,
      requestTimeout: 30_000,
      maxHeaderSize: 16_384,
    },
    forward,
  );
  server.on("connect", (_request, socket) => socket.destroy());
  server.on("upgrade", (_request, socket) => socket.destroy());
  server.on("error", () => {
    console.error("Local HTTPS ingress could not listen.");
    process.exitCode = 1;
  });
  server.listen(port, loopback, () =>
    console.log(`InvoNext ingress listening at https://${authority}.`),
  );
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => server.close());
  }
} catch {
  console.error(
    "Local HTTPS ingress requires a loopback portal build and readable TLS material.",
  );
  process.exitCode = 1;
}
