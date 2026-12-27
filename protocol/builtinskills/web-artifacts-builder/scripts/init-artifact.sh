#!/bin/bash
# Modified for Jaz to scaffold a fresh workspace project without prompts or global installs.
set -eu

project=${1:?Usage: bash init-artifact.sh project-name}
if [[ ! $project =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
  echo "Use a new directory name with lowercase letters, digits and hyphens." >&2
  exit 1
fi

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir "$project"
cp -R "$scripts/template/." "$project/"
cd "$project"
chmod -R u+w .
tar -xzf "$scripts/shadcn-components.tar.gz" -C src
cp "$scripts/../LICENSE-shadcn.txt" src/components/ui/LICENSE.txt
cp "$scripts/../LICENSE.txt" "$scripts/../NOTICE.md" .
npm install --include=dev --ignore-scripts --no-audit --no-fund
echo "Edit $project/src/App.tsx, then run the bundle script from $project."
