#!/bin/zsh
set -euo pipefail

desktop_root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(node -p "require('$desktop_root/package.json').version")"
display_version="${version%.0}"
app_path="$desktop_root/release/mac-arm64/MORROW.app"
output_path="$desktop_root/release/MORROW-$display_version-macOS-arm64.dmg"
working_root="$(mktemp -d "${TMPDIR:-/tmp}/morrow-dmg.XXXXXX")"
staging_root="$working_root/source"
temporary_dmg="$working_root/MORROW-internal-arm64.dmg"
trap 'rm -rf "$working_root"' EXIT

if [[ ! -x "$app_path/Contents/MacOS/MORROW" ]]; then
  print -u2 "找不到可执行的 arm64 App：$app_path"
  exit 1
fi

/bin/mkdir -p "$staging_root"
/usr/bin/ditto "$app_path" "$staging_root/MORROW.app"
/bin/ln -s /Applications "$staging_root/Applications"
/usr/bin/hdiutil create \
  -volname "MORROW $display_version" \
  -srcfolder "$staging_root" \
  -format UDZO \
  -imagekey zlib-level=9 \
  -ov "$temporary_dmg"
/usr/bin/hdiutil verify "$temporary_dmg"
/bin/mv -f "$temporary_dmg" "$output_path"
print "$output_path"
