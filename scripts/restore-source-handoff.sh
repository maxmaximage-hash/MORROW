#!/bin/zsh
set -euo pipefail

if [[ $# -ne 2 ]]; then
  print -u2 "用法：$0 <MORROW-source.bundle> <新的目标目录>"
  exit 2
fi

bundle_path="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
target_dir="$2"

git bundle verify "$bundle_path"
if [[ -e "$target_dir" && -n "$(find "$target_dir" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]]; then
  print -u2 "目标目录不是空目录，已停止，避免覆盖现有文件：$target_dir"
  exit 1
fi

git clone "$bundle_path" "$target_dir"
git -C "$target_dir" fsck --full
print "恢复完成：$(git -C "$target_dir" rev-parse HEAD)"
