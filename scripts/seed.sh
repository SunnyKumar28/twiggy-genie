#!/usr/bin/env bash
set -euo pipefail
archive="$(mktemp)"
trap 'unlink "$archive"' EXIT
curl --fail --silent --show-error --location 'https://github.com/neeraj0786/aiopen-r2-datasets/releases/download/twiggy-v1/twiggy_genie_v1.zip' --output "$archive"
printf '%s  %s\n' c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f "$archive" | sha256sum --check --status
mkdir -p data evals
unzip -p "$archive" twiggy_genie_v1/restaurants.json > data/restaurants.json
unzip -p "$archive" twiggy_genie_v1/dishes.json > data/dishes.json
unzip -p "$archive" twiggy_genie_v1/intents.json > evals/intents.json
node --import tsx --input-type=module -e "await import('./src/catalogue.ts')"
