# Local HTTPS release topology

The checked-in ingress is a loopback verification entry point. It terminates TLS on `127.0.0.1:3443`, forwards to Next.js on `127.0.0.1:3320` and preserves the existing same-origin API path. Next.js forwards `/api/v1/*` to NestJS on `127.0.0.1:3321`. Browser requests keep the original Origin. The ingress preserves cookie headers and streams the exact request bytes so machine webhook signatures remain valid.

```mermaid
flowchart LR
    Client["Browser or signed sender"] -->|"TLS · loopback 3443"| Ingress["Local HTTPS ingress"]
    Ingress -->|"HTTP · loopback 3320"| Web["Next.js"]
    Web -->|"Same-origin API rewrite · loopback 3321"| API["NestJS"]
    API --> DB[("PostgreSQL")]
    API --> Redis[("Redis")]
    Worker["Dedicated worker"] --> DB
    Worker --> Redis
    Worker -->|"Fixed HTTP endpoint · loopback 3322"| Peer["Partner simulator"]
```

The ingress accepts only its configured authority, drops incoming forwarded identity fields and supplies the known scheme and authority to Next.js. NestJS uses its actual socket peer for sign-in admission. All clients behind this local forwarding path share a loopback source budget, in addition to process-wide, per-account and in-flight bounds. The limits remain process-local. A multi-instance ingress must define a reviewed trusted-hop boundary and coordinated policy before applying per-client or distributed admission claims.

Session responses and rendered workspace pages use no-store policy. The ingress supplies frame, content-type, referrer and permissions headers. The Node server is bound only to IPv4 loopback, as are the frontend and API when started with the documented arguments. The worker has no browser-facing listener. The acknowledgement destination remains fixed to the isolated HTTP simulator. Do not use this verification configuration as an internet-facing ingress.

## Verification procedure

Use a disposable `invonext-p02-gate-a` checkout, ignored environment file, migrated PostgreSQL and isolated Redis with the repository's approved loopback bindings. Stop the dispatcher and simulator for this verification. Check that ports 3320, 3321 and 3443 are available before starting. Build both applications with the workspace commands. The ingress relies on the documented default Next.js API rewrite target.

Create fresh loopback TLS material in a new ignored directory. Run OpenSSL from PATH, or pass its executable path as the third script argument on Windows. The certificate has a two-day validity and IP SAN for 127.0.0.1.

```powershell
node infra/release/local-certificate.mjs .npm-cache/release-https
# If OpenSSL is not on PATH, pass the installed OpenSSL executable explicitly.
```

Keep the key in a private directory with access restricted to the local user. The verification client trusts only the specified certificate for these requests. Do not import the certificate into a global trust store or disable certificate verification.

Start the API in its own process. Set `APP_ORIGIN` to `https://127.0.0.1:3443` and supply a fresh random `INTEGRATION_KEY` through the process environment. Start the prebuilt frontend on loopback as in the README. Start the TLS ingress in its own process.

```powershell
node infra/release/local-https.mjs .npm-cache/release-https/tls-cert.pem .npm-cache/release-https/tls-key.pem
```

Run the release verification with the same HTTPS origin, pointing `GATE_B_TLS_CERTIFICATE` at the certificate. The command checks the disposable volume identities before creating fictional records.

```powershell
$env:APP_ORIGIN = 'https://127.0.0.1:3443'
$env:GATE_B_TLS_CERTIFICATE = '.npm-cache/release-https/tls-cert.pem'
node --env-file=.env --test apps/api/dist/verification/gate-b.js
```

The verification covers explicit trust, ready routing, session cookie attributes and rotation, cross-origin refusal, role and organization guards, private response caching, signed raw webhook forwarding and the unchanged sign-in budget. A single signed receipt remains in the disposable workspace with dispatch deferred. Retain the resulting history and keep the worker stopped for this stage. Stop ingress, frontend and API processes when finished, then stop the isolated Compose services without deleting volumes. Remove temporary private TLS material when it is no longer needed.

## Deployment boundary

An internet release still requires a reviewed ingress and hostname, trusted domain certificates and renewal, restricted frontend/API/service networking, an approved endpoint configuration and environment-specific security assessment. Public domain TLS, production DNS, certificate renewal and independent provider conformance are outside this local verification run.
