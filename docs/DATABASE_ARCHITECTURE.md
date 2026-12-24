# RasoiOS — Database Architecture

## 1. Engine & Conventions
- **Cloud Database:** PostgreSQL 16 (`rasoios`), managed via TypeORM explicit migrations (`synchronize: false`).
- **Primary Keys:** `uuid` (`gen_random_uuid()`).
- **Tenancy:** Every table includes `tenant_id uuid NOT NULL REFERENCES tenants(id)` and (where outlet-scoped) `outlet_id uuid NOT NULL REFERENCES outlets(id)`.
- **Money:** Stored as integer **paise** (`int` / `bigint`).
- **Timestamps:** `timestamptz` (`created_at`, `updated_at`, `deleted_at` for soft-deletes).

## 2. Existing Schema (Migrations 001–003)
- **001 (`InitAuthTenancy`):** `tenants`, `outlets`, `roles`, `permissions`, `users`, `devices`, `refresh_tokens`, `otp_codes`, `audit_logs`.
- **002 (`InitMenuManagement`):** `categories`, `items`, `item_variants`, `item_addons`, `outlet_price_overrides`, `happy_hour_rules`.
- **003 (`InitSellPhase2`):** `areas`, `tables`, `orders`, `order_items`, `kots`, `payments`.

## 3. Planned Schema Expansion (Phases 8–19)
- **Inventory & Recipes:** `ingredients`, `ingredient_units`, `recipes`, `recipe_items`, `stock_movements` (append-only), `stock_transfers`, `wastage`, `suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_receipts`.
- **CRM, Loyalty & Wallets:** `customers`, `customer_addresses`, `loyalty_ledger` (append-only), `wallets`, `wallet_ledger` (append-only).
- **Operations & Reservations:** `cash_shifts`, `cash_movements`, `expenses`, `expense_categories`, `reservations`, `waitlist`, `tasks`, `task_assignments`, `printers`, `printer_mappings`.
- **Marketing & Aggregators:** `coupons`, `coupon_redemptions`, `campaigns`, `campaign_logs`, `integrations`, `integration_webhooks`, `sync_logs`.
- **SaaS & Licensing:** `plans`, `subscriptions`, `entitlements`.

## 4. Indexing & Integrity Strategy
- Composite indexes on `(tenant_id, updated_at)` for delta sync tables.
- Composite indexes on `(tenant_id, outlet_id, created_at)` for high-volume transactional tables (`orders`, `kots`, `payments`, `audit_logs`).
- Unique constraints on `(tenant_id, outlet_id, client_order_id)` and `(tenant_id, idempotency_key)` to guarantee idempotent offline sync and webhook processing.
