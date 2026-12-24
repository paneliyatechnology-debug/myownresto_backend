# RasoiOS — Module Catalog

1. **Auth & Tenancy (`auth`):** Multi-tenant signup, OTP, PIN login, JWT + refresh rotation, roles, permission matrix, device registration, `audit_logs`.
2. **Menu Management (`menu`):** Categories, items, variants, add-ons, per-item GST (0/5/12/18/28%), HSN, happy-hour rules, outlet overrides, CSV/XLSX import, AI translation, delta sync.
3. **Orders & Table Management (`orders`):** Areas, tables, order state machine, paise billing math, split/merge/transfer, hold/resume, offline sync.
4. **KOT & KDS (`kot`):** Station-based KOT splitting, ESC/POS 58mm/80mm thermal formatting, Socket.IO `/ws/kds`, strike-off, recall, reprint, `VOID` KOTs.
5. **Payments (`payments`):** `PaymentProvider` adapter, `RazorpaySandboxAdapter`, dynamic UPI QR, HMAC webhook idempotency, cash change, refunds, EOD settlement.
6. **Inventory & Recipes (Phase 8):** Ingredients, unit conversions, append-only `stock_movements`, recipe auto-deduction, suppliers, POs, wastage.
7. **CRM, Loyalty & Wallets (Phase 9):** Customer profiles, visit history, append-only loyalty & wallet ledgers, membership tiers.
8. **Reports & Accounting (Phase 10):** Sales, GST/GSTR, expenses, petty cash, P&L, staff checklists, PDF/XLSX exports.
9. **Channels (Phases 11–15):** Waiter/Captain app, Table QR ordering, Online Ordering site, Self-Order Kiosk, Waitlist & Reservations, Swiggy/Zomato/Rapido adapters.
10. **Growth & Platform (Phases 16–19):** AdStudio, Digital Signage, AI Assistant, SaaS Subscriptions & Licensing, Super Admin Console.
