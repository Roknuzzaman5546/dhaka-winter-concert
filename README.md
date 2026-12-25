# Dhaka Winter Concert

Ticketing system for the Dhaka Winter Concert. Customers hold seats,
pay through a fake gateway, and get tickets. Organizers manage their
events and see reports.

## Setup

```bash
cp .env.example .env
docker compose up --build
```

- Web: http://localhost:3000
- API: http://localhost:3001
- API health: http://localhost:3001/health

## Test accounts

Seeded accounts will be listed here once seeding is added.

## Project layout

- `apps/api` — NestJS API and worker
- `apps/web` — Next.js frontend

## Status

Work in progress. Step 1 only: project skeleton and docker setup.
