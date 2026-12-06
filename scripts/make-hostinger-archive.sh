#!/usr/bin/env bash
# Creates a Hostinger-uploadable archive without .git, node_modules, build
# output, logs, or local secrets. Hostinger accepts .zip and .tar.gz archives.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/hostinger-upload.zip}"

case "$OUT" in
  /*) ;;
  *) OUT="$(pwd)/$OUT" ;;
esac

EXCLUDES=(
  --exclude './.git'
  --exclude './node_modules'
  --exclude '*/node_modules'
  --exclude './dist'
  --exclude '*/dist'
  --exclude './logs'
  --exclude '*/logs'
  --exclude '*.log'
  --exclude './.env'
  --exclude './.env.local'
  --exclude './.env.production'
  --exclude './.env.development'
  --exclude './.env.test'
  --exclude './backend/.data'
  --exclude './coverage'
  --exclude '*/.vite'
  --exclude './hostinger-upload.zip'
  --exclude './hostinger-upload.tar.gz'
)

rm -f "$OUT"

case "$OUT" in
  *.zip)
    if ! command -v bsdtar >/dev/null 2>&1; then
      echo "bsdtar is required to create a .zip archive." >&2
      echo "Install libarchive-tools (Debian/Ubuntu) or run with a .tar.gz name." >&2
      exit 1
    fi
    bsdtar --format=zip -cf "$OUT" -C "$ROOT" "${EXCLUDES[@]}" .
    ;;
  *)
    tar -C "$ROOT" -czf "$OUT" "${EXCLUDES[@]}" .
    ;;
esac

echo "Created $OUT"
du -h "$OUT"
