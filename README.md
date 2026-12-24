# RasoiOS — Restaurant POS & Operating System

An offline-first, multi-tenant restaurant POS & operating system suite.

## Repositories / Folders
- **Backend API:** `/home/dell/Jaydeep/PosSytem/backend` (NestJS + TypeORM + PostgreSQL + Socket.IO)
- **Frontend Web / POS / KDS:** `/home/dell/Jaydeep/PosSystem_frontend` (React + Vite + TypeScript)

## Architecture & Operations
- [ARCHITECTURE.md](docs/ARCHITECTURE.md)
- [DATABASE_ARCHITECTURE.md](docs/DATABASE_ARCHITECTURE.md)
- [API_ARCHITECTURE.md](docs/API_ARCHITECTURE.md)
- [POS_OFFLINE_ARCHITECTURE.md](docs/POS_OFFLINE_ARCHITECTURE.md)
- [MODULES.md](docs/MODULES.md)
- [SECURITY.md](docs/SECURITY.md)
- [TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md)

## Quick Start
- **Backend** — Configure the development database in `backend/.env`, then run `cd backend && npm run migration:run && npm run start:dev` (API on `:3005`, Swagger on `/api/docs`, Health on `/api/v1/health`).
- **Frontend:** `cd /home/dell/Jaydeep/PosSystem_frontend && npm run dev` (UI on `:5175`)
- **Docker Compose:** `docker compose up --build`
