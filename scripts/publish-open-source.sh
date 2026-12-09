#!/usr/bin/env bash
# Builds the public copy of AllSight: the committed tree at HEAD, minus what stays
# private, as a brand-new git repository with one commit (no history). It refuses
# while the license still has its placeholder or the tree names anything on the
# private deny list.
#
#   scripts/publish-open-source.sh <empty output dir>
#
# Private and left out: docs/planning/ (plans, status, rollout notes, briefs), docs/reading/
# (book digests) and
# .superset/ (workspace config). The deny list is docs/planning/PUBLIC-DENYLIST.txt,
# one case-insensitive extended regex per line (client names, server addresses):
# it lives in the private part so the public copy doesn't carry it.
set -euo pipefail

out=${1:?usage: scripts/publish-open-source.sh <empty output dir>}
root=$(git rev-parse --show-toplevel)
cd "$root"
[[ -z $(git status --porcelain) ]] || { echo "Commit or set aside your changes first: the copy is built from HEAD." >&2; exit 1; }
mkdir -p "$out"
[[ -z $(ls -A "$out") ]] || { echo "$out isn't empty." >&2; exit 1; }

EXCLUDE=(docs/planning docs/reading .superset)
DENYLIST=docs/planning/PUBLIC-DENYLIST.txt

git archive HEAD | tar -x -C "$out"
for p in "${EXCLUDE[@]}"; do rm -rf "${out:?}/$p"; done

fail=0
if grep -rl --exclude=publish-open-source.sh "\[LICENSOR" "$out" >/dev/null; then
  echo "The license still has its placeholder in:" >&2; grep -rl --exclude=publish-open-source.sh "\[LICENSOR" "$out" >&2; fail=1
fi
if [[ -f $DENYLIST ]]; then
  while IFS= read -r pattern; do
    [[ -z $pattern || $pattern == \#* ]] && continue
    if hits=$(grep -rliE --exclude-dir=node_modules -- "$pattern" "$out"); then
      echo "Denied pattern '$pattern' found in:" >&2; echo "$hits" >&2; fail=1
    fi
  done < "$DENYLIST"
else
  echo "No $DENYLIST: nothing checked for private names." >&2; fail=1
fi
if [[ $fail != 0 ]]; then rm -rf "${out:?}"/* "${out:?}"/.[!.]* 2>/dev/null || true; exit 1; fi

cd "$out"
git init -q -b main
git add -A
git -c user.name="AllSight" -c user.email="hello@allsight.io" commit -q -m "AllSight: first public release"
echo "Public copy ready in $out ($(git ls-files | wc -l) files, one commit). Review it, then add the remote and push."
