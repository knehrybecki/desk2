#!/bin/bash
# Pobiera znaki firm do dist/ref (poza repo). Nie dodawaj ich do gita: to cudze znaki towarowe, a repo jest publiczne.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
mkdir -p dist/ref dist/raw
fetch() { curl -fsSL --max-time 60 -o "$1" "$2"; }
fetch dist/raw/claude.zip https://assets.claude.com/ae59ca4ca194dac9c9dc3bc78c5829468cb0e8af.zip   # www.anthropic.com/press-kit
fetch dist/raw/cursor.zip https://ptht05hbb1ssoooe.public.blob.vercel-storage.com/assets/brand/cursor-brand-assets.zip   # cursor.com/brand
fetch dist/raw/openai.svg https://openai.com/favicon.svg
fetch dist/ref/antigravity.svg https://www.antigravity.google/assets/brand/logos/antigravity-symbol-full-color.svg
fetch dist/ref/opencode-l.svg https://opencode.ai/brand/files/opencode-logo-light.svg
fetch dist/ref/opencode-d.svg https://opencode.ai/brand/files/opencode-logo-dark.svg
fetch dist/ref/amp.svg https://ampcode.com/app-icon.svg
# Nie oficjalne pliki, tylko zestaw lobe-icons (MIT). Przed budową podmień na pliki Google, x.ai i Mistral.
for name in gemini-color grok mistral-color; do fetch "dist/raw/$name.svg" "https://unpkg.com/@lobehub/icons-static-svg@1.107.0/icons/$name.svg"; done
unzip -p dist/raw/claude.zip "*Claude Spark - Clay.svg" -x "__MACOSX*" > dist/ref/claude.svg
unzip -p dist/raw/cursor.zip "*CUBE_2D_LIGHT.svg" -x "__MACOSX*" > dist/ref/cursor-l.svg
unzip -p dist/raw/cursor.zip "*CUBE_2D_DARK.svg" -x "__MACOSX*" > dist/ref/cursor-d.svg
node --input-type=module -e '
import { readFileSync as r, writeFileSync as w } from "node:fs";
const d = r("dist/raw/openai.svg", "utf8").match(/ d="(M75[^"]+)"/)[1], size = (s) => s.replace(`height="1em"`, `height="24"`).replace(`width="1em"`, `width="24"`).replace(/ style="[^"]*"/, "");
for (const [n, c] of [["l", "#000"], ["d", "#fff"]]) {
  w(`dist/ref/openai-${n}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="29.487 29.964 121.035 119.954"><path fill="${c}" d="${d}"/></svg>`);
  w(`dist/ref/grok-${n}.svg`, size(r("dist/raw/grok.svg", "utf8")).replace(`fill="currentColor"`, `fill="${c}"`));
}
for (const n of ["gemini", "mistral"]) w(`dist/ref/${n}.svg`, size(r(`dist/raw/${n}-color.svg`, "utf8")));'
ls dist/ref
