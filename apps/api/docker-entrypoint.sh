#!/bin/sh
# API start-up: apply any pending migrations, then seed the venue,
# event, seats, promotions and test accounts. The seed is all
# upserts, so re-running it on every restart changes nothing.
# This is what makes a fresh clone work with a single
# `docker compose up --build -d`.
set -e
npx prisma migrate deploy
npm run db:seed
exec "$@"
