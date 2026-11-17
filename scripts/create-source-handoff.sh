#!/bin/zsh
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
output_dir="${1:-$repo_root/handoff}"
mkdir -p "$output_dir"

if [[ -n "$(git -C "$repo_root" status --porcelain)" ]]; then
  print -u2 "源码存在未提交改动；请先提交后再生成可验证接力包。"
  exit 1
fi

head_hash="$(git -C "$repo_root" rev-parse HEAD)"
short_hash="$(git -C "$repo_root" rev-parse --short=12 HEAD)"
bundle_path="$output_dir/MORROW-source-$short_hash.bundle"
manifest_path="$output_dir/MORROW-source-$short_hash-SHA256SUMS.txt"
commits_path="$output_dir/MORROW-source-$short_hash-COMMITS.txt"

git -C "$repo_root" bundle create "$bundle_path" --all
git -C "$repo_root" bundle verify "$bundle_path"
git -C "$repo_root" log --date=iso-strict --pretty=format:'%H %ad %s' --all > "$commits_path"
{
  print "# HEAD $head_hash"
  cd "$output_dir"
  shasum -a 256 "$(basename "$bundle_path")" "$(basename "$commits_path")"
} > "$manifest_path"

print "$bundle_path"
print "$manifest_path"
print "$commits_path"
