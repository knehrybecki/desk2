import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

// Produce a file: dependency for Vite projects outside this workspace, without a private registry.
const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const { name, version, type, exports, peerDependencies, dependencies } = JSON.parse(readFileSync(here("package.json"), "utf8"));
delete dependencies["@desk2/protocol"];
mkdirSync(here("dist"), { recursive: true });
cpSync(here("src"), here("dist/src"), {
  recursive: true,
  filter: (file) => !basename(file).includes(".test."),
});
copyFileSync(here("../protocol/src/avatar.ts"), here("dist/src/avatarSpec.ts"));
for (const file of ["tsconfig.json", "README.md", "../../THIRD_PARTY_NOTICES.md"]) {
  copyFileSync(here(file), here("dist/" + basename(file)));
}
writeFileSync(here("dist/package.json"), JSON.stringify({
  name, version, private: true, type, exports, peerDependencies, dependencies,
}, null, 2) + "\n");
