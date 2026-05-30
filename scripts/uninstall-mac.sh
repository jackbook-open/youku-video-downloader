#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
TARGET_DIR="${1:-"$SCRIPT_DIR/../dist/local-install/downloader"}"

if [ -d "$TARGET_DIR" ]; then
  rm -rf "$TARGET_DIR"
  echo "Removed downloader install directory: $TARGET_DIR"
else
  echo "Downloader install directory not found: $TARGET_DIR"
fi

echo "User config/log files are left in ~/.youku-downloader."
echo "Remove that directory manually if you also want to delete local settings and logs."
