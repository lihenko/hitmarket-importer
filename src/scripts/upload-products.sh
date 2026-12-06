#!/usr/bin/env bash
#
# Завантаження існуючої папки products у Cloudflare R2.
#
# Розташування скрипта:
#   hitmarket-importer/src/scripts/upload-products.sh
#
# Структура:
#   2026/
#   ├── hitmarket-importer/   ← корінь проєкту (тут .env)
#   └── powerbank-landing/
#       └── public/products   ← звідки беремо файли
#
# Запуск (з кореня hitmarket-importer):
#   ./src/scripts/upload-products.sh --dry-run   # пробний прогін
#   ./src/scripts/upload-products.sh             # справжнє завантаження

set -euo pipefail

# ---------------------------------------------------------------
# Шляхи
# ---------------------------------------------------------------

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# src/scripts → src → hitmarket-importer
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

ENV_FILE="$PROJECT_ROOT/.env"
SRC="$(cd "$PROJECT_ROOT/.." && pwd)/powerbank-landing/public/products"

# ---------------------------------------------------------------
# Перевірки
# ---------------------------------------------------------------

if ! command -v rclone >/dev/null 2>&1; then
  echo "Error: rclone is not installed (sudo snap install rclone)" >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "Error: .env not found: $ENV_FILE" >&2
  exit 1
fi

if [ ! -d "$SRC" ]; then
  echo "Error: source folder not found: $SRC" >&2
  exit 1
fi

# ---------------------------------------------------------------
# Змінні з .env
# ---------------------------------------------------------------

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

for var in R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET; do
  if [ -z "${!var:-}" ]; then
    echo "Error: $var is not set in $ENV_FILE" >&2
    exit 1
  fi
done

# ---------------------------------------------------------------
# Підключення rclone до R2 через змінні середовища
# (окремий конфіг-файл не потрібен, секрет ніде не зберігається)
# ---------------------------------------------------------------

export RCLONE_CONFIG_R2_TYPE=s3
export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_R2_ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
export RCLONE_CONFIG_R2_ACL=private
export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true

DEST="r2:${R2_BUCKET}/products"

# ---------------------------------------------------------------
# Запуск
# ---------------------------------------------------------------

FILES_COUNT="$(find "$SRC" -type f | wc -l)"

echo "Source:      $SRC ($FILES_COUNT files)"
echo "Destination: $DEST"
echo

# Додаткові прапорці (наприклад --dry-run) передаються як аргументи.
rclone copy "$SRC" "$DEST" \
  --progress \
  --transfers 8 \
  --header-upload "Cache-Control: public, max-age=31536000, immutable" \
  "$@"

echo
echo "Done. Objects in bucket folder:"
rclone size "$DEST"