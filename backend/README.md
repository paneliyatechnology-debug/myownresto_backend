# RasoiOS Backend — Module 4.1: Accounts, Outlets, Roles & Permissions

## Features Implemented
- **Multi-tenant Restaurant Signup:** Creates `tenant`, primary `outlet`, default `roles` (`owner`, `manager`, `cashier`, `waiter`, `kitchen`), permission matrix, and `owner` user.
- **Auth:** Phone OTP request/verify (returns `devOtp` in non-production), fast staff PIN login for POS switching, JWT access + rotating refresh tokens, and logout.
- **Multi-outlet & Staff Management:** Create/list outlets and staff users scoped to `tenant_id`.
- **Device Registration:** Binds POS/KIOSK hardware fingerprints to `tenant_id` and `outlet_id` with `license_state` (`trial` | `active` | `grace` | `suspended`).
- **Server-side RBAC & Tenant Isolation:** `JwtAuthGuard` + `PermissionsGuard` enforce permissions and reject cross-tenant tampering.
- **Audit Log:** Records `tenant.signup`, `auth.otp_*`, `auth.pin_login`, `auth.logout`, `outlet.created`, `staff.created`, `device.registered`, and `permission.updated`.
- **Money & GST Utility (`src/common/money.util.ts`):** Integer paise math and per-item GST calculation (0/5/12/18/28%, inclusive & exclusive, CGST+SGST split).

## Setup & Run
```bash
cd backend
cp .env.example .env
# Ensure PostgreSQL database `rasoios` exists and matches DATABASE_URL in .env
npm install
npm run migration:run
npm run seed
npm run start:dev
```

## Build & Test
```bash
npm run build
npm test
```

## Key Endpoints (`/api/v1`)
- `POST /api/v1/auth/signup` — Restaurant & owner signup
- `POST /api/v1/auth/otp/request` — Request phone OTP
- `POST /api/v1/auth/otp/verify` — Verify OTP & get JWT tokens
- `POST /api/v1/auth/pin-login` — Fast POS staff PIN login
- `POST /api/v1/auth/refresh` — Rotate refresh token
- `POST /api/v1/auth/logout` — Revoke refresh token & log out
- `GET /api/v1/auth/me` — Current authenticated user & permissions
- `POST /api/v1/outlets` / `GET /api/v1/outlets` — Outlet management
- `POST /api/v1/staff` / `GET /api/v1/staff` — Staff management
- `POST /api/v1/devices/register` — Register POS/KIOSK device
- `GET /api/v1/permissions/matrix` / `PATCH /api/v1/permissions/matrix` — Role permission matrix
- `GET /api/v1/audit-logs` — Tenant audit trail

## Client printer installation

Use the Linux or Windows machine running the POS API as the print host. Phones and tablets using that API share its configured queues. A remote cloud API cannot see a USB device on a cashier's laptop. For that deployment use a local print service or the browser's manual print flow. The included Alpine container does not include host printer access.

1. Install the printer driver and load the correct roll. On Linux start CUPS and verify that the API service account can use `lp`, `lpstat`, `lpoptions` and `lpinfo`. Allow a new private raw queue through `lpadmin` only where supported, or install the queue in Linux Printers. On Windows enable Print Spooler, install a local USB printer and check that the API account has Windows PowerShell, PrintManagement and PnpDevice access. Raw printing needs permission to use Add-Type. Avoid running the API as administrator.
2. For a shared database set `POS_USB_TENANT_ID` and `POS_USB_OUTLET_ID` to the outlet connected to this machine. Restart after environment changes. Without these variables, automatic discovery requires all configured routes to belong to one outlet or, with no routes, a single outlet in the database. Set `POS_USB_OUTLET_ID=off` on remote servers. Keep `POS_PRINTER_DIR` writable, private and persistent. The default is .config/myownresto/printers under the server account's home.
3. In Settings → Printers, use **Scan USB**. A single recognized receipt printer or A4 queue can be selected on first print. Check the actual paper. For multiple printers, unknown models or changed hardware, choose the device and save the profile. This overrides the default queue for the outlet. Explicit kitchen station routes remain in effect.
4. Choose ESC/POS for compatible receipt printers, TSPL for compatible labels with measured width, height, gap and resolution, or system driver for A4 with A4 selected in driver defaults. Check the printer language before sending raw bytes. Raw tickets support printable ASCII. Use manual system printing for unsupported languages, graphics or other command formats.
5. Send **test KOT** and **test bill**. Verify the paper, alignment and full totals. Disconnect USB and scan to check offline status. Reconnect, check for old jobs and resume a paused OS queue if necessary. Restart the API and verify the selected printer is retained. Repeat on each supported OS and actual model before delivery.

An accepted job only confirms spooler submission. Inspect pending jobs before reprinting. A printer outage does not undo an order or a payment.
