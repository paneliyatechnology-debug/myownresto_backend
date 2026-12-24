# RasoiOS — Master System Architecture

## 1. Repository Inspection & Current State
RasoiOS is an **existing, active multi-tenant restaurant POS & operating system** split into two independent repositories/folders:
- **Backend (`/home/dell/Jaydeep/PosSytem/backend`):** NestJS v10, TypeScript, TypeORM, PostgreSQL 16, Socket.IO (`/ws/kds`), Jest.
- **Frontend (`/home/dell/Jaydeep/PosSystem_frontend`):** React 18, Vite 5, TypeScript, Socket.IO Client, custom CSS design system (`src/index.css`).

### Existing Implemented Functionality
1. **Auth & Multi-Tenancy (`auth`):** Restaurant signup, phone OTP login, staff PIN login, JWT access + rotating refresh tokens, device registration, 5 default roles (`owner`, `manager`, `cashier`, `waiter`, `kitchen`), permission matrix, and `audit_logs`.
2. **Menu Management (`menu`):** Categories, items, variants, add-ons, per-item GST (0/5/12/18/28%, inclusive/exclusive), HSN, happy-hour rules, outlet price overrides, CSV/XLSX bulk import, AI translation, and `since`-based delta sync.
3. **Core POS & Tables (`orders`):** Areas, tables, order state machine (`open → kot_sent → billed → settled | void`), integer-paise billing math, split bill, merge/transfer, hold/resume, and idempotent `/orders/sync`.
4. **KOT & KDS (`kot`):** Station-based KOT splitting, ESC/POS 58mm/80mm thermal formatter, `VOID` KOTs, and real-time WebSocket KDS (`/ws/kds`).
5. **Payments (`payments`):** `PaymentProvider` interface, `RazorpaySandboxAdapter`, dynamic UPI QR, HMAC-SHA256 idempotent webhooks, cash change calculation, refunds, and EOD settlement.

### Architectural Gaps Identified
- **API Docs & Observability:** No Swagger/OpenAPI (`/api/docs`), no standardized `HttpExceptionFilter`, and no `/api/v1/health` probe.
- **Infrastructure & Queues:** No `docker-compose.yml`, Redis cache/queue worker layer, or GitHub Actions CI.
- **Offline POS Storage:** Browser POS currently uses `localStorage`; production desktop/Android POS requires SQLite with a versioned sync engine.
- **Remaining Domain Modules (Phases 8–19):** Inventory/Recipes/Procurement, CRM/Loyalty/Wallet, Full Reports/Accounting, Waiter/QR/Online/Kiosk, Waitlist/Reservations, Aggregators, AdStudio, AI Assistant, Subscriptions, and Super Admin.

## 2. Target System Architecture
```
+-------------------------------------------------------------------+
|                        CLIENTS & TERMINALS                         |
|  Web Admin & POS (React) | Desktop/Android POS (Flutter+SQLite)   |
|  KDS Display (WebSocket) | Self-Order Kiosk | QR Table / Online   |
+-------------------------------------------------------------------+
                               | HTTPS (REST) + WSS (Socket.IO)
                               v
+-------------------------------------------------------------------+
|                   NESTJS API GATEWAY (/api/v1)                     |
|  JwtAuthGuard -> PermissionsGuard -> TenantScope -> Controllers   |
+-------------------------------------------------------------------+
         |                                      |
         v                                      v
+-------------------------+          +------------------------------+
|  PostgreSQL 16 (Cloud)  |          |  Redis (Cache + BullMQ Jobs) |
|  Multi-tenant, ACID     |          |  KDS pub/sub, Sync, Campaigns|
+-------------------------+          +------------------------------+
```

## 3. Core Architectural Invariants
1. **Strict Tenant & Outlet Isolation:** Every operational table carries `tenant_id` and `outlet_id`; every service query filters by `tenantId` from the verified JWT.
2. **Integer Paise Money:** All monetary amounts are stored as `int` / `bigint` paise (`₹100 = 10000`). No floating-point currency math.
3. **Append-Only Ledgers:** Stock movements, loyalty points, wallet balances, and audit logs are append-only ledgers.
4. **Server-Side RBAC:** `PermissionsGuard` enforces permissions on every endpoint regardless of UI state.
5. **Offline-First:** POS terminals persist orders locally first and sync idempotently using `client_order_id` UUIDs.
