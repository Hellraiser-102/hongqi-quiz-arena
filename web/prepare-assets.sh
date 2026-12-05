#!/bin/sh
set -eu

cd "$(dirname "$0")"
mkdir -p vendor
scratch="$(mktemp -d vendor/.download.XXXXXX)"
trap 'rm -r "$scratch"' EXIT

# 固定版本来自项目官方 CDN。校验后才替换本地生成的 SDK 文件。
curl -fsSL --max-time 60 -o "$scratch/cloudbase.full.js" \
  'https://static.cloudbase.net/cloudbase-js-sdk/2.32.0/cloudbase.full.js'
curl -fsSL --max-time 60 -o "$scratch/xlsx.full.min.js" \
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'

(
  cd "$scratch"
  shasum -a 256 -c <<'CHECKSUMS'
ae6ce81765d508b4444485320e5fe8b13c4b93a198213d369e21100c44cc092d  cloudbase.full.js
cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41  xlsx.full.min.js
CHECKSUMS
)
cp ../templates/题库导入模板.xlsx "$scratch/"
mv "$scratch/cloudbase.full.js" "$scratch/xlsx.full.min.js" "$scratch/题库导入模板.xlsx" vendor/
