// Gera o latest.json lido pelo atualizador.
// Uso: node scripts/manifest.mjs <versão> <instalador> <URL do instalador>
import { readFileSync } from "node:fs";
const [version, installer, url] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !installer || !url)
  throw Error("Informe versão, instalador e URL.");
const signature = readFileSync(installer + ".sig", "utf8").trim();
console.log(
  JSON.stringify(
    {
      version,
      pub_date: new Date().toISOString(),
      platforms: { "windows-x86_64": { signature, url } },
    },
    null,
    2,
  ),
);
