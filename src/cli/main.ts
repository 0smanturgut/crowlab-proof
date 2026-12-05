import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  canonicalJson,
  commitMemo,
  type MemoTransaction,
  normalizeRule,
  ruleHash,
  verifyCommitment,
} from "../board/commit";
import { encodeFillCheck } from "../check/fillcheck";
import { runFillCheck } from "../check/run";
import { createSolanaRpc } from "../check/solana";
import { type CoingeckoPlan, createCoingecko } from "../coingecko/client";
import { buildDataset, fetchLaunches, parseLaunchList } from "../dataset/build";
import { backtestDataset, datasetCoverage, decodeDataset, encodeDataset } from "../dataset/dataset";
import { type Strategy, strategyProblems } from "../engine/strategy";
import { fileCache } from "./file-cache";
import { formatBacktest, formatCoverage, formatFillCheck } from "./report";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const STRATEGIES = join(ROOT, "strategies");

const HELP = `CrowLab Proof: test a memecoin rule on every coin, dead ones included.

  pnpm proof launches --from <iso> --to <iso> [--sample 300] [--offset 0] [--out launches.json]
      Every Pump launch in a window (up to 7 days), from CrowLab's onchain index. No key needed.

  pnpm proof dataset --from <iso> --to <iso> [--sample 300] [--hours 48] [--out data/<name>.json]
                     [--launches launches.json] [--resume data/<name>.json]
      Load each sampled coin's Coingecko candles and save them as a dataset. --resume keeps the
      coins an earlier run loaded and retries the ones that failed.

  pnpm proof backtest --data data/<name>.json --strategy <name or file> [--trades 10] [--json]
                      [--horizon-hours 24]
      Run a rule over a dataset: every coin, and the survivors only, side by side.

  pnpm proof strategies
      List the example rules in strategies/.

  pnpm proof fillcheck [--pools 5] [--per-pool 8] [--pool <address>]... [--rpc <url>] [--out <file>]
      Are the numbers right? Takes recent Pump curve trades from Coingecko, reads each one's
      transaction from Solana (SOLANA_RPC_URL, or the public endpoint), and checks the engine's
      fill, fee and reserves against what the program recorded.

  pnpm proof commit --strategy <name or file>
      Print the rule's canonical JSON, its SHA-256 fingerprint and the memo that commits it on
      Solana. Seal it on crowlab.ai/proof with a wallet (sealing is committing), or send the
      memo with any tool.

  pnpm proof verify --sig <signature> [--strategy <file>] [--rpc <url>]
      Check a commitment: read the transaction from Solana, recompute the rule's fingerprint and
      compare. The rule comes from crowlab.ai's board unless --strategy gives it.

Keys (.env): COINGECKO_API_KEY and COINGECKO_API_PLAN (pro or demo). Without a key, Coingecko's
keyless onchain API (GeckoTerminal) is used. It allowed 2 to 10 calls a minute in our runs, so keep
keyless samples small (40 coins take 20 minutes to an hour).
`;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const num = (v: string | undefined, label: string) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) fail(`${label} must be a number.`);
  return n;
};

const readJson = (path: string) => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (e) {
    fail(`Could not read ${path}: ${(e as Error).message}`);
  }
};

function writeOut(path: string, text: string) {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, text);
}

function coingeckoFromEnv() {
  const envFile = join(process.cwd(), ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const apiKey = process.env.COINGECKO_API_KEY?.trim() || undefined;
  const raw = process.env.COINGECKO_API_PLAN?.trim() || undefined;
  if (raw && !["pro", "demo", "public"].includes(raw))
    fail("COINGECKO_API_PLAN must be pro, demo or public.");
  const plan = (apiKey ? (raw ?? "pro") : "public") as CoingeckoPlan;
  return createCoingecko({
    apiKey,
    plan,
    cache: fileCache(join(process.cwd(), ".cache", "coingecko")),
  });
}

function loadStrategy(arg: string): Strategy {
  const path = existsSync(arg)
    ? arg
    : join(STRATEGIES, arg.endsWith(".json") ? arg : `${arg}.json`);
  if (!existsSync(path)) fail(`No strategy "${arg}". Try: pnpm proof strategies`);
  const s = readJson(path) as Strategy;
  const problems = strategyProblems(s);
  if (problems.length) fail(`${path}: ${problems.join(" ")}`);
  return s;
}

const stamp = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace(/[-:]/g, "");

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values: v } = parseArgs({
    args: rest,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      sample: { type: "string" },
      offset: { type: "string" },
      hours: { type: "string" },
      out: { type: "string" },
      launches: { type: "string" },
      resume: { type: "string" },
      api: { type: "string" },
      data: { type: "string" },
      strategy: { type: "string" },
      trades: { type: "string" },
      json: { type: "boolean" },
      "horizon-hours": { type: "string" },
      pool: { type: "string", multiple: true },
      pools: { type: "string" },
      "per-pool": { type: "string" },
      rpc: { type: "string" },
      sig: { type: "string" },
    },
  });

  switch (command) {
    case "launches": {
      if (!v.from || !v.to) fail("launches needs --from and --to.");
      const r = await fetchLaunches(
        {
          from: v.from,
          to: v.to,
          sample: num(v.sample, "--sample"),
          offset: num(v.offset, "--offset"),
        },
        { baseUrl: v.api },
      );
      process.stdout.write(
        `${r.launches.length} launches, 1 in ${r.universe.sample.every} of the ${r.universe.total - r.universe.mayhem} standard launches in the window (${r.universe.mayhem} mayhem-mode launches of ${r.universe.total} are left out).\n`,
      );
      if (v.out) {
        writeOut(v.out, JSON.stringify(r.raw, null, 2));
        process.stdout.write(`Saved to ${v.out}\n`);
      }
      return;
    }

    case "dataset": {
      const previous = v.resume ? decodeDataset(readFileSync(v.resume, "utf8")) : undefined;
      let list: ReturnType<typeof parseLaunchList>;
      if (previous) list = { universe: previous.universe, launches: previous.launches };
      else if (v.launches) list = parseLaunchList(readJson(v.launches));
      else {
        if (!v.from || !v.to) fail("dataset needs --from and --to (or --launches, or --resume).");
        list = await fetchLaunches(
          {
            from: v.from,
            to: v.to,
            sample: num(v.sample, "--sample") ?? 300,
            offset: num(v.offset, "--offset"),
          },
          { baseUrl: v.api },
        );
      }
      const cg = coingeckoFromEnv();
      const w = list.universe.window;
      const out =
        v.out ??
        v.resume ??
        join("data", `proof_${stamp(w.from)}_${stamp(w.to)}_n${list.launches.length}.json`);
      process.stderr.write(
        `Loading ${list.launches.length} coins with the ${cg.plan} plan${cg.plan === "public" ? " (keyless: slow, about 2 calls per coin at 30 a minute)" : ""}.\n`,
      );
      let failed = 0;
      const dataset = await buildDataset(cg, list.universe, list.launches, {
        hoursPerCoin: num(v.hours, "--hours") ?? previous?.hoursPerCoin,
        previous,
        onProgress: (p) => {
          if (!p.ok) failed++;
          if (process.stderr.isTTY)
            process.stderr.write(
              `\r  ${p.done}/${p.total} coins${failed ? `, ${failed} failed` : ""}   `,
            );
          else if (p.done % 25 === 0 || p.done === p.total)
            process.stderr.write(
              `  ${p.done}/${p.total} coins${failed ? `, ${failed} failed` : ""}\n`,
            );
        },
      });
      if (process.stderr.isTTY) process.stderr.write("\n");
      writeOut(out, encodeDataset(dataset));
      process.stdout.write(
        [
          `Saved ${out} (${dataset.calls.total} Coingecko calls, ${dataset.calls.cached} from cache).`,
          ...formatCoverage(dataset, datasetCoverage(dataset)),
          dataset.attribution,
          "",
        ].join("\n"),
      );
      return;
    }

    case "backtest": {
      if (!v.data || !v.strategy) fail("backtest needs --data and --strategy.");
      const dataset = decodeDataset(readFileSync(v.data, "utf8"));
      const strategy = loadStrategy(v.strategy);
      const horizon = num(v["horizon-hours"], "--horizon-hours");
      const r = backtestDataset(dataset, strategy, {
        horizonMin: horizon === undefined ? undefined : horizon * 60,
      });
      if (v.json) {
        const { coins: _coins, ...rest } = r;
        process.stdout.write(
          `${JSON.stringify({ ...rest, attribution: dataset.attribution }, null, 2)}\n`,
        );
      } else
        process.stdout.write(
          `${formatBacktest(dataset, r, { trades: num(v.trades, "--trades") })}\n`,
        );
      return;
    }

    case "fillcheck": {
      const cg = coingeckoFromEnv();
      const rpc = createSolanaRpc({
        url: v.rpc ?? (process.env.SOLANA_RPC_URL?.trim() || undefined),
      });
      process.stderr.write(
        `Checking Pump trades: Coingecko ${cg.plan} plan, Solana RPC ${rpc.host}.\n`,
      );
      const report = await runFillCheck(cg, rpc, {
        pools: v.pool,
        poolCount: num(v.pools, "--pools"),
        tradesPerPool: num(v["per-pool"], "--per-pool"),
        onProgress: (done, total) => {
          if (process.stderr.isTTY) process.stderr.write(`\r  ${done}/${total} trades   `);
        },
      });
      if (process.stderr.isTTY) process.stderr.write("\n");
      const out = v.out ?? join("data", `fillcheck_${stamp(report.builtAt)}.json`);
      writeOut(out, encodeFillCheck(report));
      process.stdout.write(
        v.json
          ? `${JSON.stringify(report.summary, null, 2)}\n`
          : `${formatFillCheck(report)}\nSaved ${out}\n`,
      );
      return;
    }

    case "commit": {
      if (!v.strategy) fail("--strategy is required.");
      const rule = normalizeRule(loadStrategy(v.strategy));
      const hash = await ruleHash(rule);
      process.stdout.write(
        [
          `Rule:        ${canonicalJson(rule)}`,
          `Fingerprint: ${hash} (SHA-256 of the rule above)`,
          `Memo:        ${commitMemo(hash)}`,
          "",
          "Commit it on crowlab.ai/proof (open the rule, name it, Commit on Solana). Or put the",
          "memo in a transaction from your own wallet with any tool that adds a memo, then register",
          "the signature: POST https://crowlab.ai/api/v1/proof/rules",
          '  {"rule": <the rule above>, "signature": "<signature>"}',
          "",
        ].join("\n"),
      );
      return;
    }

    case "verify": {
      if (!v.sig) fail("--sig is required.");
      const api = (v.api ?? "https://crowlab.ai/api/v1").replace(/\/$/, "");
      let rule: Strategy;
      if (v.strategy) rule = loadStrategy(v.strategy);
      else {
        const res = await fetch(`${api}/proof/rules/${encodeURIComponent(v.sig)}`);
        if (!res.ok) fail(`The board has no rule for that signature (${res.status}).`);
        rule = ((await res.json()) as { rule: Strategy }).rule;
      }
      const normalized = normalizeRule(rule);
      const rpc = createSolanaRpc({
        url: v.rpc ?? (process.env.SOLANA_RPC_URL?.trim() || undefined),
      });
      const tx = (await rpc.getTransaction(v.sig)) as unknown as MemoTransaction | null;
      if (!tx) fail(`${rpc.host} has no confirmed transaction ${v.sig}.`);
      const c = await verifyCommitment(tx, normalized);
      process.stdout.write(
        [
          `Verified: the transaction commits "${normalized.name}".`,
          `  Fingerprint ${c.hash}`,
          `  Signed by   ${c.signer}`,
          `  Block time  ${c.blockTime ? new Date(c.blockTime * 1000).toISOString() : "unknown"} (slot ${c.slot})`,
          `  Read from   ${rpc.host}`,
          "",
        ].join("\n"),
      );
      return;
    }

    case "strategies": {
      for (const f of readdirSync(STRATEGIES)
        .filter((f) => f.endsWith(".json"))
        .sort()) {
        const s = readJson(join(STRATEGIES, f)) as Strategy;
        process.stdout.write(`  ${f.replace(/\.json$/, "").padEnd(18)} ${s.name}\n`);
      }
      return;
    }

    default:
      process.stdout.write(HELP);
      if (command && command !== "help" && command !== "--help") process.exitCode = 1;
  }
}

main().catch((e: unknown) => fail((e as Error).message));
