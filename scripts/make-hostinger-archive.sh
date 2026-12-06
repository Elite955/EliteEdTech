#!/usr/bin/env bash
# Creates a Hostinger-uploadable archive without .git, node_modules, build
# output, logs, or local secrets. Hostinger accepts .tar.gz archives.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/hostinger-upload.tar.gz}"

case "$OUT" in
  /*) ;;
  *) OUT="$(pwd)/$OUT" ;;
esac

rm -f "$OUT"

tar -C "$ROOT" -czf "$OUT" \
  --exclude='./.git' \
  --exclude='./node_modules' \
  --exclude='*/node_modules' \
  --exclude='./dist' \
  --exclude='*/dist' \
  --exclude='./logs' \
  --exclude='*/logs' \
  --exclude='*.log' \
  --exclude='./.env' \
  --exclude='./.env.local' \
  --exclude='./.env.production' \
  --exclude='./.env.development' \
  --exclude='./.env.test' \
  --exclude='./backend/.data' \
  --exclude='./coverage' \
  --exclude='*/.vite' \
  --exclude='./hostinger-upload.tar.gz' \
  --exclude='./hostinger-upload.zip' \
  .

echo "Created $OUT"
du -h "$OUT"
