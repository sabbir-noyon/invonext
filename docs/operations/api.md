# REST API and integration contracts

The API serves its current OpenAPI document at `/api/v1/openapi.json`. Use the portal origin for browser calls. NestJS enforces authorization and chooses the active organization from the authenticated session.

## Common operations

1. Submit JSON to `POST /api/v1/auth/sign-in` with `email` and `password`. A successful response issues a server-side session cookie. Browser code should use the cookie automatically.
2. Read `GET /api/v1/auth/session` to obtain the active organization and effective role. Use `POST /api/v1/auth/organization` to switch organizations when authorized. A switch rotates the cookie.
3. Send mutations from the configured application origin and include the active organization in `X-InvoNext-Organization` where defined by the endpoint. Browser requests should let the platform set Origin.
4. Sign out through `POST /api/v1/auth/sign-out`. Logout revokes the active session.

```js
const response = await fetch("/api/v1/stock/balances?page=1&limit=20");
if (!response.ok) throw new Error("Stock lookup failed");
const { items, total } = await response.json();
```

Important list routes include `/products`, `/skus`, `/warehouses`, `/suppliers`, `/purchase-orders`, `/sales-orders`, `/integrations/events` and `/stock/movements` under the API prefix. Use the path's documented status, search and page filters. Integration and inventory reconciliation use bounded cursor pages.

## Mutations and errors

Receiving, adjustment, sales lifecycle and recovery commands use an `Idempotency-Key` where documented. Retain the same key and content when retried after an uncertain client response. A different input with an existing key is a conflict. An organization switch invalidates any stale mutation context.

| HTTP | Meaning                                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | Invalid input, path, page or filter.                                                                                                                     |
| 401  | Missing, invalid, expired or revoked session, or failed authentication.                                                                                  |
| 403  | Current role, origin or security policy denied the operation.                                                                                            |
| 404  | Record absent from the current organization's authorized scope.                                                                                          |
| 409  | Command conflicts with current business state, organization or prior identity. Inspect the response without assuming every conflict is a stock shortage. |
| 429  | Admission limit reached. Check the existing policy before retrying.                                                                                      |
| 503  | Dependency or transaction unavailable within the configured bound.                                                                                       |

For example, an eligible recovery uses `POST /api/v1/integrations/outbox/{id}/recovery` with an `Idempotency-Key`, expected organization and an object like `{"reason":"Confirmed the peer refusal was resolved"}`. Success returns `recovery` metadata and a `replayed` flag. Owner and Admin are allowed to schedule a bounded cycle by the backend. A business rejection or unknown outbound delivery requires investigation.

## Signed partner webhook

Send the exact UTF-8 JSON body to `POST /api/v1/webhooks/{connector-id}` with `X-InvoNext-Event-Id`, a Unix seconds `X-InvoNext-Timestamp` and `X-InvoNext-Signature`. Compute lowercase hex HMAC-SHA256 with the connector secret over `invonext.webhook.v1\n{connector-id}\n{event-id}\n{timestamp}\n` followed by the untouched bytes. The content type is application/json. The handler rejects altered bytes, stale or future timestamps outside the contract, conflicting identity reuse and oversized bodies. HTTP 202 proves durable receipt and PROCESS intent. Follow the event detail for business status and separate ACK confirmation.
