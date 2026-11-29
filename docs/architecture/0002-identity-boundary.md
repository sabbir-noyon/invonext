# Identity and organization boundary

The browser sends relative requests to the Next.js origin. The existing rewrite forwards those requests to the loopback NestJS API, including Origin, Cookie and Set-Cookie. The API checks a configured APP_ORIGIN rather than trusting request Host or forwarded headers. Requests that change state must have the exact configured Origin and application/json content type. Private responses use Cache-Control: no-store, and browser requests opt out of caching.

NestJS creates opaque random session tokens and keeps only their SHA-256 digests in PostgreSQL. Cookies are host-only, HttpOnly and SameSite=Lax. HTTPS uses a Secure __Host- cookie. Plain HTTP is restricted to a loopback development origin and uses a separate local cookie name. Sign-in opens a new session family and organization selection rotates within the current family. Rotation and sign-out serialize by family. A recently replaced token can only sign out its family during a brief grace period. Expiration and revocation are checked server-side. Each authenticated request resolves the current membership from the database. A session selects one organization at a time.

Passwords use Node.js scrypt with independent salts and a bounded verification budget. Sign-in throttling includes per-account and connection limits. The local proxy shares the loopback connection budget across its clients. Controlled provisioning creates memberships and accounts from the local command line. The portal offers sign-in, organization selection and sign-out.

| Role              | Read catalog, warehouses and suppliers | Manage products, SKUs and warehouses | Manage suppliers |
| ----------------- | -------------------------------------- | ------------------------------------ | ---------------- |
| Owner             | Yes                                    | Yes                                  | Yes              |
| Admin             | Yes                                    | Yes                                  | Yes              |
| Inventory Manager | Yes                                    | Yes                                  | No               |
| Order Operator    | Yes                                    | No                                   | No               |
| Viewer            | Yes                                    | No                                   | No               |

Every command scopes the target to the current organization in NestJS. Business mutations require X-InvoNext-Organization to match the verified session organization. This precondition detects outdated browser tabs after a context switch. Composite database keys also constrain SKU-to-product and session-to-membership relationships. SKU codes are normalized to upper case and unique within an organization, including archived items. Archival preserves identifiers and history. A product with active SKUs cannot be archived until those SKUs are archived. Authenticated session changes and business mutations write audit records with the actor, organization, action, entity and time in the same transaction. Local account provisioning is an offline operator action.

The local ingress contract is verified with the browser. Deployment under an HTTPS ingress requires validating that ingress separately.
