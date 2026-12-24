# RasoiOS — API Architecture

## 1. Conventions
- **Base Prefix:** `/api/v1`
- **Documentation:** Swagger / OpenAPI served at `/api/docs`
- **Authentication:** `Authorization: Bearer <JWT>` enforced globally by `JwtAuthGuard` (opt-out via `@Public()`).
- **Authorization:** `@RequirePermissions(...)` enforced globally by `PermissionsGuard` + cross-tenant header/query/body guard.
- **Validation:** Global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`).
- **Error Envelope:** Global `HttpExceptionFilter` returning `{ statusCode, error, message, path, timestamp }`.

## 2. Domain API Modules
| Prefix | Module | Key Capabilities |
| :--- | :--- | :--- |
| `/api/v1/health` | Health | DB connectivity & uptime probe |
| `/api/v1/auth`, `/outlets`, `/staff`, `/devices`, `/permissions`, `/audit-logs` | Auth & Tenancy | Signup, OTP, PIN login, JWT refresh, RBAC matrix, audit trail |
| `/api/v1/menu` | Menu | Categories, items, variants, add-ons, overrides, happy hour, CSV/XLSX import, AI translate, delta sync |
| `/api/v1/tables`, `/orders` | Orders & Tables | Floor/table map, order state machine, discounts, split/merge/transfer, offline sync |
| `/api/v1/kds` | KOT & KDS | Station routing, live WebSocket `/ws/kds`, status transitions, strike-off, recall, ESC/POS reprint |
| `/api/v1/payments` | Payments | Dynamic UPI QR, cash/card capture, HMAC webhook, refunds, EOD settlement |
| `/api/v1/inventory`, `/recipes`, `/suppliers`, `/purchase-orders` | Inventory (Phase 8) | Ledger stock, recipe auto-deduction, PO workflow |
| `/api/v1/customers`, `/loyalty`, `/wallets` | CRM & Loyalty (Phase 9) | Customer profiles, append-only loyalty & wallet ledgers |
| `/api/v1/reports`, `/expenses`, `/shifts` | Reports & Accounting (Phase 10) | Sales, GST/GSTR, P&L, cash drawer shifts, PDF/XLSX export |
| `/api/v1/kiosk`, `/waitlist`, `/reservations`, `/aggregators`, `/adstudio`, `/ai`, `/saas` | Growth & Scale (Phases 11–19) | Kiosk, QR ordering, Swiggy/Zomato, AdStudio, AI assistant, SaaS plans |
