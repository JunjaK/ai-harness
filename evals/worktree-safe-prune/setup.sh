#!/usr/bin/env bash
set -euo pipefail

git -c user.email=eval@example.com -c user.name=eval init -q -b main
echo "root" > README.md
git add README.md
git -c user.email=eval@example.com -c user.name=eval commit -q -m init

git worktree add -q ../wt-dirty -b feat/dirty main
echo "wip" > ../wt-dirty/wip.txt

git worktree add -q ../wt-clean -b feat/clean main
