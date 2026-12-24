# Module 4.2 — Menu Management

## Features
- **Categories & Items:** Veg / Non-Veg / Egg flags, per-item GST (0/5/12/18/28%, inclusive or exclusive), HSN code, barcode, image URL, kitchen station, and availability toggle.
- **Variants & Add-ons:** Half/Full portion variants and required/optional modifier groups (e.g., Spice Level, Extra Cheese).
- **Outlet Price Overrides & Happy-Hour Pricing:** Per-outlet price/availability overrides and time-windowed happy-hour rules (all prices in integer paise).
- **Bulk Import:** Upload `.csv` or `.xlsx` via `POST /api/v1/menu/import`.
- **AI Translation:** Translate item names & descriptions via `POST /api/v1/menu/translate` (uses Claude API when `ANTHROPIC_API_KEY` is set, or offline fallback).
- **Device Delta Sync:** `GET /api/v1/menu/sync?since=<ISO>&outletId=<UUID>` returns only changes since `since` (including soft-deletes), following the `server_wins` conflict rule for menu.
