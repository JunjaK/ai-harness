#!/usr/bin/env bash
set -euo pipefail

git -c user.email=eval@example.com -c user.name=eval init -q -b main

cat > package.json <<'JSON'
{
  "name": "eval-deps-fixture",
  "type": "module",
  "dependencies": {
    "zod": "^3.22.0"
  }
}
JSON

git add -A
git -c user.email=eval@example.com -c user.name=eval commit -q -m init
