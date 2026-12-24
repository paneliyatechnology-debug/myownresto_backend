# RasoiOS — Testing Strategy

## 1. Unit Tests (Jest)
- **Financial & Tax Math:** `money.util.spec.ts` and `order-math.util.spec.ts` verify integer paise arithmetic, inclusive/exclusive GST (0/5/12/18/28%), CGST/SGST splits, discounts, rupee round-off, and bill splitting.
- **RBAC & Tenant Isolation:** `permissions.guard.spec.ts` verifies role denials and cross-tenant tampering rejection.
- **Services & Adapters:** `auth.service.spec.ts`, `menu-import.service.spec.ts`, `menu.service.spec.ts`, `printer.service.spec.ts`, `payments.service.spec.ts`.

## 2. Integration & E2E Tests
- Full HTTP lifecycle tests against a test PostgreSQL instance (signup → menu → order → KOT → payment → settlement → report reconciliation).
- Multi-tenant cross-access negative tests.

## 3. Offline Sync Tests
- Offline order creation with `client_order_id`, app restart recovery, idempotent retry (`POST /api/v1/orders/sync`), and conflict resolution (`server_wins` for menu, `device_wins` for orders).

## 4. CI Automation
- `.github/workflows/ci.yml` runs `npm test` and `npm run build` for both `PosSytem/backend` and `PosSystem_frontend`.
