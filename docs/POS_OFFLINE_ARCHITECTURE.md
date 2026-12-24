# RasoiOS — POS Offline-First Architecture

## 1. Core Principle
A restaurant cash register must **never** stop taking orders or printing KOTs when internet connectivity drops.

## 2. Local Storage & Sync Lifecycle
1. **Local Database:**
   - **Desktop / Android POS (Flutter):** SQLite (`sqflite` / `drift`) storing cached menu, tables, local orders, order items, KOT queue, and pending payments.
   - **Web POS Fallback:** IndexedDB / `localStorage` queue (`rasoios_offline_orders`) for resilient browser operation.
2. **Order Creation Offline:**
   - Device generates a `client_order_id` (UUID v4) locally.
   - Order is persisted locally, KOTs are routed over LAN ESC/POS printers, and the event is appended to `local_sync_queue`.
3. **Background Sync Worker:**
   - Exponential backoff retry (`2s, 5s, 15s, 60s`).
   - Sends `POST /api/v1/orders/sync` with `client_order_id`.
   - Server performs an idempotent upsert (`UNIQUE(tenant_id, outlet_id, client_order_id)`); duplicate retries return `deduplicated: true` without creating duplicate orders.
4. **Conflict Resolution Rules:**
   - **Menu & Pricing:** `server_wins` (pulled via `GET /api/v1/menu/sync?since=<ISO>`).
   - **Orders & KOTs:** `device_wins` (created at the terminal, synced idempotently to cloud).
   - **Stock Movements:** Append-only ledger (`stock_movements`) merged chronologically.
   - **Payments:** Online UPI/Card confirmations require server webhook or polling verification; offline mode queues cash orders and blocks unverified UPI confirmation.
