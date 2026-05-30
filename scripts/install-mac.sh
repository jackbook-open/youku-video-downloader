#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
TARGET_DIR="${1:-"$ROOT_DIR/dist/local-install/downloader"}"
OUTPUT_DIR="${YOUKU_DOWNLOADER_OUTPUT_DIR:-"$ROOT_DIR/downloads"}"
PACKAGE_BUNDLE="$ROOT_DIR/downloader/youku-downloader.js"
REPO_BUNDLE="$ROOT_DIR/dist/downloader/youku-downloader.js"
BUNDLE="$PACKAGE_BUNDLE"

if [ ! -f "$BUNDLE" ]; then
  BUNDLE="$REPO_BUNDLE"
fi

if [ ! -f "$BUNDLE" ]; then
  echo "Build output not found. Running npm build..."
  (cd "$ROOT_DIR" && npm run build)
  BUNDLE="$REPO_BUNDLE"
fi

mkdir -p "$TARGET_DIR" "$OUTPUT_DIR"
cp "$BUNDLE" "$TARGET_DIR/youku-downloader.js"
README="$(dirname "$BUNDLE")/README.txt"
if [ -f "$README" ]; then
  cp "$README" "$TARGET_DIR/README.txt"
fi

cat > "$TARGET_DIR/start-youku-downloader.sh" <<EOF
#!/usr/bin/env sh
export YOUKU_DOWNLOADER_OUTPUT_DIR="$OUTPUT_DIR"
exec node "\$(dirname "\$0")/youku-downloader.js" "\$@"
EOF
chmod +x "$TARGET_DIR/start-youku-downloader.sh"

echo "Installed downloader to: $TARGET_DIR"
echo "Default output directory: $OUTPUT_DIR"
echo "Run: $TARGET_DIR/start-youku-downloader.sh"
