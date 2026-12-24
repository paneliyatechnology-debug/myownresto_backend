# RasoiOS — Security Architecture

1. **Tenant Isolation:** Every database table includes `tenant_id` (and `outlet_id`). `JwtAuthGuard` extracts `tenantId` from the signed JWT; `PermissionsGuard` rejects any request whose `x-tenant-id`, `query.tenantId`, or `body.tenantId` mismatches the JWT `tenantId`.
2. **Server-Side RBAC:** `@RequirePermissions(...)` is enforced on the NestJS backend via `PermissionsGuard` (`APP_GUARD`), never solely in the UI.
3. **Authentication & Tokens:**
   - Short-lived JWT access tokens (`15m`) + rotating `bcrypt`-hashed refresh tokens (`30d`) stored in `refresh_tokens`.
   - Staff PINs and OTP codes are `bcrypt`-hashed (`cost=10`) and never returned in API responses.
4. **Input Validation & Injection Prevention:** Global `ValidationPipe` strips unknown fields (`whitelist: true`, `forbidNonWhitelisted: true`). TypeORM parameterized queries prevent SQL injection.
5. **Payment & Webhook Security:** Card numbers are never stored. Provider webhooks require HMAC-SHA256 signature verification (`x-webhook-signature`) and `idempotency_key` deduplication.
6. **Audit Trail:** Sensitive actions (signup, login, logout, outlet/staff/device creation, permission changes, discounts, voids, payments, refunds) are recorded in `audit_logs`.
