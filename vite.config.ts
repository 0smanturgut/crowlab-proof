import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { decodeDataset } from "./src/dataset/dataset";

const DATA = fileURLToPath(new URL("./data", import.meta.url));

/**
 * Serves the datasets in data/ (built with `pnpm proof dataset`) to the local app:
 * GET /api/datasets lists them, GET /api/datasets/<file> returns one. Local only.
 */
function localDatasets(): Plugin {
  return {
    name: "proof-local-datasets",
    configureServer(server) {
      server.middlewares.use("/api/datasets", async (req, res) => {
        const send = (status: number, body: string) => {
          res.statusCode = status;
          res.setHeader("content-type", "application/json");
          res.end(body);
        };
        try {
          const files = (await readdir(DATA).catch(() => [] as string[]))
            .filter((f) => f.startsWith("proof_") && f.endsWith(".json"))
            .sort()
            .reverse();
          const name = decodeURIComponent((req.url ?? "/").replace(/^\/+/, ""));
          if (!name) {
            const list = [];
            for (const f of files) {
              const d = decodeDataset(await readFile(join(DATA, f), "utf8"));
              const day = (iso: string) => iso.slice(0, 16).replace("T", " ");
              list.push({
                id: f,
                label: `${day(d.universe.window.from)} to ${day(d.universe.window.to)} UTC`,
                coins: d.launches.length,
                window: d.universe.window,
                builtAt: d.builtAt,
              });
            }
            return send(200, JSON.stringify(list));
          }
          if (!files.includes(name))
            return send(404, JSON.stringify({ error: "No such dataset." }));
          return send(200, await readFile(join(DATA, name), "utf8"));
        } catch (e) {
          return send(500, JSON.stringify({ error: (e as Error).message }));
        }
      });
    },
  };
}

export default defineConfig({
  root: "app",
  plugins: [react(), localDatasets()],
  build: { outDir: "../dist", emptyOutDir: true },
});
