# Service availability and readiness

| Endpoint                   | Meaning                                                                         | Healthy response                                                     |
| -------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `GET /healthz`             | Next.js can serve a request through the selected ingress.                       | HTTP 200, `{"status":"live"}`                                        |
| `GET /api/v1/health/live`  | The NestJS API process can respond.                                             | HTTP 200, `{"status":"live"}`                                        |
| `GET /api/v1/health/ready` | PostgreSQL answers the foundation migration probe and Redis responds to a ping. | HTTP 200 with the dependency states. HTTP 503 if either check fails. |

Responses use `Cache-Control: no-store`. The frontend liveness route makes no upstream calls. A frontend can stay available while the API or its dependencies are unavailable. The readiness check covers database and Redis connectivity and does not measure worker progress. Inspect the worker state and acknowledgements separately when verifying asynchronous processing.

For the local sample, open `http://127.0.0.1:3320/healthz` and `http://127.0.0.1:3320/api/v1/health/ready`. In the verified HTTPS topology, use the same paths on the trusted ingress. A failed request to a stopped service is an availability failure.

For a future Render frontend web service, select `/healthz` as its health-check path. Use a separate readiness check if deployment must verify the API and its dependencies. Once an owner-approved HTTPS deployment exists, an UptimeRobot HTTP GET monitor can check the public `/healthz` URL without cookies or credentials. If business readiness is also monitored, track `/api/v1/health/ready` separately and evaluate the HTTP result. Check provider restrictions and cold starts when choosing an interval and alert policy.

## Future deployment configuration example

The frontend build uses `INVONEXT_API_ORIGIN` as the destination for its same-origin API rewrite. The following values illustrate the frontend contract. Replace the example address only after provisioning an approved, reachable API with the intended ingress and trusted network boundary.

```dotenv
INVONEXT_API_ORIGIN=https://api.example.invalid
NEXT_TELEMETRY_DISABLED=1
```

```sh
npm ci
npm run build -w @invonext/web
npx --no-install next start apps/web --hostname 0.0.0.0 --port "$PORT"
```

Keep the workspace root as the build directory. The provider supplies `PORT`. The example describes only the frontend and requires release verification in the selected hosting environment. The current API and worker release configuration is loopback-oriented. A cloud deployment also needs reviewed API binding, migrations, database and Redis connectivity, a worker runtime and a peer-delivery policy. The [local HTTPS topology](../../infra/release/README.md) describes the verified setup.
