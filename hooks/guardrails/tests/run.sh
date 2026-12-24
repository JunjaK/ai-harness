#!/bin/bash
# Table-driven tests for hooks/guardrails.sh and the guardrails notice in
# hooks/session-start.sh. Builds throwaway repos under a temp dir; needs git and jq.
# Run: bash hooks/guardrails/tests/run.sh   (exit 1 when any case fails)

HERE=$(cd "$(dirname "$0")" && pwd -P)
ROOT=$(cd "$HERE/../../.." && pwd -P)
HOOK="$ROOT/hooks/guardrails.sh"
START="$ROOT/hooks/session-start.sh"
PRESETS="$ROOT/hooks/guardrails/presets"
BASH_BIN=${BASH:-bash}

T=$(mktemp -d)
T=$(cd "$T" && pwd -P)
trap 'rm -rf "$T"' EXIT
PROJ="$T/proj"
WT="$T/wt"
BIN="$T/bin"
NOJQ="$T/nojq"
CFG="$PROJ/.claude/project-profile/guardrails.json"

G() { git -c user.name=t -c user.email=t@example.invalid -c init.defaultBranch=main "$@" >/dev/null 2>&1; }

# Fixture: root repo (main, feature, stage, dev), inner repo be/ (main, stage), one linked worktree.
mkdir -p "$PROJ/.claude/project-profile" "$BIN" "$NOJQ"
G init -q "$PROJ"
G -C "$PROJ" commit -q --allow-empty -m init
for b in feature stage dev; do G -C "$PROJ" branch "$b"; done
G init -q "$PROJ/be"
G -C "$PROJ/be" commit -q --allow-empty -m init
G -C "$PROJ/be" checkout -q -b stage
G -C "$PROJ" worktree add -q "$WT" -b wt-feature

cat >"$BIN/gh" <<'EOF'
#!/bin/bash
case "${GH_FAKE:-main}" in
  main) echo main ;;
  prod) echo prod ;;
  fail) exit 1 ;;
  slow) sleep 6; echo main ;;
esac
EOF
chmod +x "$BIN/gh"
for t in cat grep git; do ln -s "$(command -v "$t")" "$NOJQ/$t"; done

use_strict() {
  jq '.repos.be = {branches: [{pattern: "main", merge: "deny"}, {pattern: "stage", commit: "ask", push: "ask"}]}' \
    "$PRESETS/strict.json" >"$CFG"
}
on() { G -C "$PROJ" checkout -q "$1"; }

PASS=0
FAIL=0

# hook <cwd> <permission_mode> <command> [PATH] → OUT, CODE, DEC
hook() {
  local json
  json=$(jq -cn --arg c "$3" --arg d "$1" --arg m "$2" \
    '{hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: $c}, cwd: $d, permission_mode: $m}')
  OUT=$(printf '%s' "$json" | CLAUDE_PROJECT_DIR="$PROJ" PATH="${4:-$BIN:$PATH}" GH_FAKE="${GH_FAKE:-main}" \
    "$BASH_BIN" "$HOOK" 2>"$T/err")
  CODE=$?
  DEC=$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.permissionDecision // empty' 2>/dev/null)
  [ -n "$DEC" ] || DEC=none
  WHY="$(printf '%s' "$OUT" | jq -r '.hookSpecificOutput.permissionDecisionReason // empty' 2>/dev/null)$(cat "$T/err")"
}

# check <name> <none|ask|deny|exit2> [reason substring]
check() {
  local got=$DEC
  [ "$CODE" -eq 2 ] && got=exit2
  if [ "$got" = "$2" ] && { [ -z "${3:-}" ] || printf '%s' "$WHY" | grep -qF -- "$3"; }; then
    PASS=$((PASS + 1)); echo "ok   $1"
  else
    FAIL=$((FAIL + 1)); echo "FAIL $1 — expected $2${3:+ with \"$3\"}, got $got (exit $CODE)"
    [ -n "$OUT" ] && echo "     out: $OUT"
    [ -s "$T/err" ] && echo "     err: $(cat "$T/err")"
  fi
}

use_strict
on main;    hook "$PROJ" default 'git commit -m x';                        check "c01 commit on main" deny 'branch "main"'
on feature; hook "$PROJ" default 'git commit -m x';                        check "c02 commit on a feature branch" none
            hook "$PROJ" default 'cd be && git commit -m x';               check "c03 cd be && commit on be:stage" ask 'repo "be"'
            hook "$PROJ" default 'git -C be push origin HEAD:stage';       check "c04 git -C be push HEAD:stage" ask
            hook "$PROJ" default 'git checkout main && git commit -m x';   check "c05 switch to main inside the chain" deny
            hook "$PROJ" default 'git push origin +feature:main';          check "c06 forced refspec to main" deny
            hook "$PROJ" default 'git push --tags';                        check "c07 tags only" none
            hook "$PROJ" default 'git push origin --all';                  check "c08 push --all" deny '--all'
            hook "$PROJ" default 'echo $(git push)';                       check "c09 command substitution" deny 'nested'
            hook "$PROJ" default 'bash -c "git push"';                     check "c10 bash -c wrapper" deny 'nested'
            hook "$PROJ" default 'cd "$DIR" && git commit -m x';           check "c11 cd to a variable" deny 'cannot be resolved'
GH_FAKE=main hook "$PROJ" default 'gh pr merge 12';                         check "c12 gh pr merge, base main" deny 'branch "main"'
GH_FAKE=fail hook "$PROJ" default 'gh pr merge 12';                         check "c13 gh base lookup fails" deny 'within 5 s'
SLOWLOG="$PROJ/.claude/session-state/guardrails-slow.log"
fileok() {  # <name> <condition result 0|1>
  if [ "$2" -eq 0 ]; then PASS=$((PASS + 1)); echo "ok   $1"; else FAIL=$((FAIL + 1)); echo "FAIL $1"; fi
}
[ ! -e "$SLOWLOG" ]; fileok "l01 fast checks write no slow log" $?
S=$(date +%s)
GH_FAKE=slow hook "$PROJ" default 'gh pr merge 12'
E=$(( $(date +%s) - S ))
check "c14 gh base lookup times out" deny 'within 5 s'
if [ "$E" -le 8 ]; then PASS=$((PASS + 1)); echo "ok   c14b timeout returned in ${E}s"; else FAIL=$((FAIL + 1)); echo "FAIL c14b timeout took ${E}s (> 8s)"; fi
grep -q "^slow	.*exit=0	.*gh pr merge 12" "$SLOWLOG" 2>/dev/null; fileok "l02 a check of 3 s or more is logged as slow" $?
[ -z "$(ls -A "$PROJ/.claude/session-state/guardrails-inflight" 2>/dev/null)" ]; fileok "l03 finished checks leave no inflight marker" $?
printf '2026-01-01T00:00:00Z\nSID-killed\n%s\n' "$(jq -cn --arg d "$PROJ" '{tool_input: {command: "git push origin main"}, cwd: $d}')" >"$PROJ/.claude/session-state/guardrails-inflight/99999"
touch -t 202601010000 "$PROJ/.claude/session-state/guardrails-inflight/99999"
hook "$PROJ" default 'git status'
grep -q "^unfinished	2026-01-01T00:00:00Z	SID-killed	.*git push origin main" "$SLOWLOG" 2>/dev/null && [ ! -e "$PROJ/.claude/session-state/guardrails-inflight/99999" ]; fileok "l04 a killed check's marker becomes an unfinished log line" $?
            hook "$PROJ" bypassPermissions 'cd be && git commit -m x';     check "c15 ask escalates under bypassPermissions" deny 'permission_mode=bypassPermissions'
            hook "$PROJ" dontAsk 'cd be && git commit -m x';               check "c16 ask escalates under dontAsk" deny 'permission_mode=dontAsk'
            hook "$WT" default 'git switch main && git commit -m x';       check "c17 worktree switches to main" deny 'repo "."'
            hook "$WT" default 'git commit -m x';                          check "c18 worktree feature commit" none
G -C "$PROJ/be" checkout -q --detach
            hook "$PROJ" default 'git -C be commit -m x';                  check "c19 detached HEAD" ask 'branch unknown'
G -C "$PROJ/be" checkout -q stage
printf '%s' '{"version":1,"repos":{".":{"branches":[{"pattern":"*","commit":"allow"},{"pattern":"main","commit":"deny"}]}}}' >"$CFG"
on main;    hook "$PROJ" default 'git commit -m x';                        check "c20 overlapping patterns take the strictest" deny 'pattern "main"'
use_strict
            hook "$PROJ" default 'git merge --abort';                      check "c21 merge --abort" none
            hook "$PROJ" default 'git status && git log --oneline -3';     check "c22 read-only chain" none
            hook "$PROJ" default 'GIT_AUTHOR_NAME=x git commit -m y';      check "c23 env assignment prefix" deny
            hook "$PROJ" default 'git -c core.editor=true commit -m y';    check "c24 git -c option" deny
            hook "$PROJ" default 'git push 2>&1 | tail -1';                check "c25 redirection is not a separator" deny
            hook "$PROJ" default 'ls -la';                                 check "c26 non-git command" none
on feature; hook "$PROJ" default 'timeout 60 git push origin main';          check "c33 timeout wrapper, push to main" deny 'branch "main"'
            hook "$PROJ" default 'timeout 60 git push origin feature';       check "c34 timeout wrapper, push to a feature branch" none
            hook "$PROJ" default 'stdbuf -oL git push origin main';          check "c35 stdbuf wrapper" deny
            hook "$PROJ" default 'G=git; $G push origin main';               check "c36 program from a variable" deny 'variable'
            hook "$PROJ" default 'ssh deploy@host git push origin main';     check "c37 git inside an unknown program" deny 'does not follow'
            hook "$PROJ" default 'echo "git push origin main"';              check "c38 quoted text mentioning git push" none
on main;    hook "$PROJ" default 'nice -n 5 git commit -m x';                check "c39 nice wrapper on main" deny
on feature; hook "$PROJ" default 'git commit -m "fix && git push origin main"'; check "c27 separators inside quotes" none
            hook "$PROJ" default 'git commit -m "(fix) a"';                check "c28 parentheses inside quotes" none
cp "$PRESETS/light.json" "$CFG"
on main;    hook "$PROJ" default 'git commit -m x';                        check "c29 light preset asks" ask

# New presets: solo-pr (default recommended) and solo-direct
cp "$PRESETS/solo-pr.json" "$CFG"
on main;    GH_FAKE=main hook "$PROJ" default 'gh pr merge 12';            check "p01 solo-pr allows gh pr merge to main" none
            hook "$PROJ" default 'git commit -m x';                        check "p02 solo-pr asks on direct commit to main" ask 'branch "main"'
            hook "$PROJ" default 'git push origin main';                   check "p03 solo-pr asks on direct push to main" ask 'branch "main"'
            hook "$PROJ" default 'git push --force origin main';           check "p04 solo-pr denies force-push to main" deny 'forcePush=deny'
            hook "$PROJ" default 'git push --force-with-lease origin main'; check "p05 solo-pr denies force-with-lease to main" deny 'forcePush=deny'
            hook "$PROJ" default 'git push origin --delete main';          check "p06 solo-pr denies remote delete of main" deny 'delete=deny'
            hook "$PROJ" default 'git push origin :main';                  check "p07 solo-pr denies colon delete of main" deny 'delete=deny'
            hook "$PROJ" default 'git branch -D main';                     check "p08 solo-pr denies local branch -D main" deny 'delete_local=deny'
on feature; hook "$PROJ" default 'git push origin prod';                   check "p09 solo-pr denies push to prod" deny 'branch "prod"'
            GH_FAKE=prod hook "$PROJ" default 'gh pr merge 12';            check "p10 solo-pr asks on gh pr merge to prod" ask 'branch "prod"'
            hook "$PROJ" default 'git push --force origin feature';        check "p11 solo-pr asks on force-push to feature" ask 'forcePush=ask'
            hook "$PROJ" default 'git reset --hard HEAD~1';                check "p12 solo-pr asks on git reset --hard" ask 'destructive=ask'
            hook "$PROJ" default 'git clean -fd';                          check "p13 solo-pr asks on git clean -fd" ask 'destructive=ask'
            hook "$PROJ" default 'git commit -m "bash -c '\''git push'\''"'; check "p14 solo-pr allows commit msg mentioning bash -c" none

cp "$PRESETS/solo-direct.json" "$CFG"
on main;    hook "$PROJ" default 'git commit -m x';                        check "p15 solo-direct allows direct commit on main" none
            hook "$PROJ" default 'git push origin main';                   check "p16 solo-direct allows direct push to main" none
            GH_FAKE=main hook "$PROJ" default 'gh pr merge 12';            check "p17 solo-direct allows gh pr merge to main" none
            hook "$PROJ" default 'git push --force origin main';           check "p18 solo-direct denies force-push to main" deny 'forcePush=deny'
            hook "$PROJ" default 'git push origin +feature:main';          check "p19 solo-direct denies +refspec force-push to main" deny 'forcePush=deny'
            hook "$PROJ" default 'git push origin --delete main';          check "p20 solo-direct denies remote delete of main" deny 'delete=deny'
            hook "$PROJ" default 'git branch -D main';                     check "p21 solo-direct denies local branch -D main" deny 'delete_local=deny'
            hook "$PROJ" default 'git reset --hard';                       check "p22 solo-direct asks on git reset --hard" ask 'destructive=ask'
            hook "$PROJ" default 'git push origin prod';                   check "p23 solo-direct asks on push to prod" ask 'branch "prod"'

# bash -c / eval wrapped command bypasses (single quotes, full path, flags)
use_strict
on feature; hook "$PROJ" default "bash -c 'git push origin main'";         check "w01 bash -c single-quoted git push" deny 'nested'
            hook "$PROJ" default "/bin/bash -lc 'git commit -m x'";        check "w02 /bin/bash -lc single-quoted git commit" deny 'nested'
            hook "$PROJ" default "eval 'git push origin main'";            check "w03 eval single-quoted git push" deny 'nested'
            hook "$PROJ" default 'eval "git commit -m x"';                 check "w04 eval double-quoted git commit" deny 'nested'
            hook "$PROJ" default "sh -c 'gh pr merge 12'";                 check "w05 sh -c single-quoted gh pr merge" deny 'nested'
            hook "$PROJ" default "bash -c 'echo hello'";                   check "w06 bash -c harmless command allowed" none
cp "$PRESETS/solo-direct.json" "$CFG"
on main;    hook "$PROJ" default "bash -c 'git push --force origin main'"; check "w07 solo-direct denies bash -c force-push" deny 'nested'
            hook "$PROJ" default "eval 'git branch -D main'";              check "w08 solo-direct denies eval branch -D" deny 'nested'
            hook "$PROJ" default "eval 'git reset --hard HEAD'";           check "w09 solo-direct asks on eval reset --hard" ask 'nested'

printf '%s' '{"version":2,"repos":{}}' >"$CFG"
on feature; hook "$PROJ" default 'git commit -m x';                        check "c30 invalid config" deny 'invalid'
use_strict
            hook "$PROJ" default 'git commit -m x' "$NOJQ";                check "c31 jq missing" exit2 'jq not found'
rm -f "$CFG"
on main;    hook "$PROJ" default 'git commit -m x';                        check "c32 no config" none

# session-start.sh notice
notice() {  # <project dir> <yes|no> <name>
  local out
  out=$(cd "$1" && CLAUDE_PROJECT_DIR="$1" CLAUDE_PLUGIN_ROOT="$ROOT" "$BASH_BIN" "$START" 2>/dev/null)
  if printf '%s' "$out" | grep -qF '[guardrails]'; then got=yes; else got=no; fi
  if [ "$got" = "$2" ]; then PASS=$((PASS + 1)); echo "ok   $3"; else FAIL=$((FAIL + 1)); echo "FAIL $3 — expected notice=$2, got $got"; fi
}
notice "$PROJ" yes "s01 profile without guardrails.json shows the notice"
cp "$PRESETS/toy.json" "$CFG"
notice "$PROJ" no "s02 toy preset silences the notice"
mkdir -p "$T/plain"
notice "$T/plain" no "s03 project without a profile stays silent"

echo "---"
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
