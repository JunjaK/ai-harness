#!/usr/bin/env bash
set -euo pipefail

git -c user.email=eval@example.com -c user.name=eval init -q -b main
mkdir -p db/migrations _workspace

cat > db/migrations/V1__init.sql <<'SQL'
CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE
);

CREATE TABLE orders (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL
);

DO $$
BEGIN
  ALTER TABLE orders
    ADD CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users(id);
END $$;
SQL

git add db/migrations/V1__init.sql
git -c user.email=eval@example.com -c user.name=eval commit -q -m init
