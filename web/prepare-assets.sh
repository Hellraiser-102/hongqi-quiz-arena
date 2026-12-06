#!/bin/sh
set -eu

cd "$(dirname "$0")"
mkdir -p vendor
scratch="$(mktemp -d "$PWD/vendor/.download.XXXXXX")"
trap 'rm -r "$scratch"' EXIT
build_dir=../scripts/web-build

# 安装锁定并校验完整性的构建依赖，不执行依赖安装脚本。
npm ci --prefix "$build_dir" --ignore-scripts --no-audit --no-fund
node "$build_dir/build.cjs" "$scratch"

# 校验后只提取官方包的原始浏览器文件和对应许可证。
curl -fsSL --max-time 60 -o "$scratch/sheetjs.tgz" \
  'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz'
(
  cd "$scratch"
  shasum -a 256 -c <<'CHECKSUMS'
8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8  sheetjs.tgz
CHECKSUMS
  tar -xOzf sheetjs.tgz package/dist/xlsx.full.min.js > xlsx.full.min.js
  tar -xOzf sheetjs.tgz package/dist/LICENSE > sheetjs-license.txt
  shasum -a 256 -c <<'CHECKSUMS'
cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41  xlsx.full.min.js
4d2a38ac35cda06a555c84074a819d413339cd3691b822cae50f8f322fe01f64  sheetjs-license.txt
CHECKSUMS
)
cp ../templates/题库导入模板.xlsx "$scratch/"
mv "$scratch/cloudbase.full.js" "$scratch/cloudbase.full.js.LEGAL.txt" \
  "$scratch/cloudbase-licenses.txt" "$scratch/xlsx.full.min.js" "$scratch/sheetjs-license.txt" \
  "$scratch/题库导入模板.xlsx" vendor/
