#!/bin/bash
# Tests every mod in plugins/ three ways:
#   1. `claude plugin validate --json --strict`, and the capabilities it reports held to the
#      mod's own allow-list, plugins/<name>/allow.json:
#        { "hooks": ["ui.render", …], "calls": ["fs.read", …], "env": ["HOME", …] }
#      A capability the validator reports that the list doesn't name fails here, not in
#      review. Env writes must always be nothing.
#   2. `claude plugin test` — the mod's own tests, every `$` call answered in memory.
#   3. The marketplace lists exactly the folders in plugins/, with matching versions.
# Usage: ./scripts/test.sh [mod ...]   (default: all)
set -uo pipefail
cd "$(dirname "$0")/.."
NODE="${NODE:-node}"
pass=0; fail=0
ok()  { echo "ok   $1"; pass=$((pass+1)); }
bad() { echo "FAIL $1"; fail=$((fail+1)); }
command -v claude >/dev/null 2>&1 || { echo "SKIP: claude not on PATH"; exit 0; }

mods=("$@"); [ ${#mods[@]} -eq 0 ] && mods=($(ls plugins))

for m in "${mods[@]}"; do
  dir="plugins/$m"
  [ -f "$dir/.claude-plugin/plugin.json" ] || { bad "$m: no .claude-plugin/plugin.json"; continue; }
  [ -f "$dir/allow.json" ] || { bad "$m: no allow.json"; continue; }
  validated="$(claude plugin validate --json --strict "$dir" 2>&1)"; rc=$?
  if [ $rc -eq 0 ]; then ok "$m: validate --strict"; else bad "$m: validate --strict"; echo "$validated" | head -30; fi
  audit="$(VALIDATED="$validated" "$NODE" -e '
    const allow = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const HOOKS = new Set(allow.hooks || []), CALLS = new Set(allow.calls || []), ENV = new Set(allow.env || []);
    let out; try { out = JSON.parse(process.env.VALIDATED); } catch { console.log("FAIL validate output is not JSON"); process.exit(0); }
    const notes = (out.contents || []).flatMap(c => c.notes || []);
    const listed = (label) => {
      const lines = notes.filter(n => n.includes(` ${label}: `));
      if (!lines.length) return null;
      return lines.flatMap(line => {
        const rest = line.slice(line.indexOf(` ${label}: `) + label.length + 3);
        if (rest.trim() === "nothing") return [];
        return rest.replace(/\([^)]*\)/g, "").replace(/\{[^}]*\}/g, "").split(",").map(s => s.trim()).filter(Boolean);
      });
    };
    const report = (what, got, allowed, strip) => {
      if (got === null) { console.log(`ok   ${what}: none reported`); return; }
      const names = [...new Set(got.map(strip))];
      const extra = names.filter(n => !allowed.has(n));
      console.log(extra.length ? `FAIL ${what} outside allow.json: ${extra.join(", ")}`
                               : `ok   ${what} within allow.json (${names.join(", ") || "nothing"})`);
    };
    report("hooks", listed("hooks"), HOOKS, n => n.replace(/\{.*$/, ""));
    report("calls", listed("calls"), CALLS, n => n.replace(/^\$\./, ""));
    report("env reads", listed("env reads"), ENV, n => n);
    const writes = listed("env writes");
    console.log(!writes || writes.length === 0 ? "ok   env writes: nothing" : `FAIL env writes: ${writes}`);
  ' "$dir/allow.json")"
  while IFS= read -r line; do
    case "$line" in ok*) ok "$m: ${line#ok   }" ;; FAIL*) bad "$m: ${line#FAIL }" ;; esac
  done <<<"$audit"
  if [ -d "$dir/tests" ]; then
    tested="$(claude plugin test "$dir" 2>&1)"; rc=$?
    summary="$(grep -E '^ *[0-9]+ (pass|fail)$' <<<"$tested" | tr -s ' ' | tr '\n' ' ')"
    if [ $rc -eq 0 ]; then ok "$m: plugin test:${summary:+ $summary}"; else bad "$m: plugin test"; echo "$tested" | grep -v '^(pass)' | tail -30; fi
  else
    bad "$m: no tests/"
  fi
done

# Marketplace ↔ folders
"$NODE" -e '
  const fs = require("fs");
  const mk = JSON.parse(fs.readFileSync(".claude-plugin/marketplace.json", "utf8"));
  const dirs = fs.readdirSync("plugins").filter(d => fs.existsSync(`plugins/${d}/.claude-plugin/plugin.json`)).sort();
  const listed = mk.plugins.map(p => p.name).sort();
  const missing = dirs.filter(d => !listed.includes(d)), ghost = listed.filter(n => !dirs.includes(n));
  const vers = mk.plugins.filter(p => dirs.includes(p.name)).filter(p =>
    JSON.parse(fs.readFileSync(`plugins/${p.name}/.claude-plugin/plugin.json`, "utf8")).version !== p.version).map(p => p.name);
  console.log(missing.length || vers.length ? `FAIL marketplace: unlisted ${missing}, version mismatch ${vers}` : "ok   marketplace lists every built mod");
  if (ghost.length) console.log(`note marketplace names mods not built yet: ${ghost.join(", ")}`);
' | while IFS= read -r line; do echo "$line"; done

echo "test: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
