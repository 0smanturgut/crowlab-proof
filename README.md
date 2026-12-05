# CrowLab Proof

**Memecoin backtests lie, because they only look at the coins that survived. CrowLab Proof tests a trading rule on every coin, dead ones included, and checks its own fills against real trades on Solana.**

Proof is the new feature of **CrowLab: Solana memecoins, with proof**, our entry in the Long Tail hackathon (Coingecko API × Superteam, Trading & Financial Markets track). [CrowLab](https://crowlab.ai) is a Solana memecoin terminal that shows the evidence behind every warning. Proof was built for the hackathon, from 2 Dec 2026, and this repository is its code.

**Live: [crowlab.ai/proof](https://crowlab.ai/proof)** · In your browser and on Telegram: [crowlab.ai/apps](https://crowlab.ai/apps) · Everything shipped since 1 Dec: [crowlab.ai/changelog](https://crowlab.ai/changelog)

![Buy every launch on every Pump launch of 27 Nov to 2 Dec 2026: a survivors-only test says +24.3% a trade; on every coin it is −8.5% a trade over 4,075 trades, 4,063 of them in coins that died.](docs/results.png)

_"Buy every launch" on the six complete days of 27 Nov – 2 Dec 2026 (5,856 launches, 4,089 with a Coingecko price), as the page showed it on 5 Dec. Tested on the 12 coins still alive a day later, it makes +24.3% a trade. Tested on every coin, it loses 8.5% a trade over 4,075 trades, and 4,063 of those trades were in coins that died. The 95% luck range, −9.4% to −7.7%, stays below zero. The page adds each new day about 48 hours after it ends, so its numbers move._

## Try it in a minute

- **On the web:** open [crowlab.ai/proof](https://crowlab.ai/proof), pick an example rule, and compare "every coin" with "survivors only". Open "Show the data" on any trade to see the candles and fills behind it. Scroll down to "Rules that can't be tuned after the fact" for rules whose authors sealed them on Solana before their results existed, and to "Are the numbers right?" for the fill check.
- **On your machine:** `pnpm install && pnpm app`. The app lists the daily datasets published on crowlab.ai, so it works without a key and without building anything.

## The problem

Most memecoins on Solana die within hours. Take a rule like "buy when the market cap passes $6k, sell at 2x or −35%". Tested on coins that are still trading, it looks great, because the coins that went to zero are no longer in the list. That is survivorship bias, and it is why most backtests of memecoin strategies are fiction.

## What Proof does

1. **Tests on the graveyard too.** The coin list is every launch in the period, from CrowLab's index of Pump's onchain launch events. A coin is in the list whether it lived or died. Prices come from Coingecko's onchain candles.
2. **Gets the fills right, and proves it.** Every trade opens to the candles and the fills behind it:

   ![One trade opened: the coin's candles with the buy and the sell, the itemised fills, and the raw Coingecko candles behind them.](docs/trade.png)
   - A Pump bonding curve is a constant product on virtual reserves, so the reserves can be rebuilt from the price alone. Every simulated buy and sell is priced to the token.
   - CrowLab's 0.8% fee, Pump's fee, PumpSwap's tiered fees (read from chain), the network fee and price impact are itemised on every trade.
   - The fill check (below) re-prices real Pump trades and compares the result with their Solana transactions.
3. **Fills pessimistically.**
   - Entry is at the signal candle's close, or at the next minute's open if that is higher.
   - A coin that moves to PumpSwap inside a minute is priced from PumpSwap's close for that minute, since its curve can no longer be bought.
   - When a candle touches both the stop and the target, the stop counts first.
   - A gap through the stop sells at the open.
   - A dead coin is valued at what selling it would really return.
4. **Shows the bias.** The same trades are summarised twice: on every coin, and on the survivors only. The difference is the part of the "edge" that was never there.
5. **Shows coverage and the margin of error.** Coins without candles are counted and shown, never dropped quietly. The fill check measures how far minute candles can sit from the real price, so results come with their margin. And a few lucky trades can make any rule look good, so every average trade comes with a 95% range (a seeded bootstrap of its trades, `src/engine/stats.ts`), and the page says in one sentence whether the result is more than luck. On the board, a sealed rule's live run is compared with its backtest the same way.

6. **Seals rules on Solana before their results exist.** A backtest can be tuned until it looks good, so a backtest alone proves little. On crowlab.ai, anyone can seal a rule: their wallet signs a memo holding the rule's SHA-256 fingerprint (the code and the command line call this a commitment). From then on, the board, "Rules that can't be tuned after the fact", tests the rule only on the UTC days that began after the seal, on every launch, dead coins included, and shows it next to the backtest the author could see. Each seal is public and can be checked by anyone (see `pnpm proof verify` below). The first seal of a rule counts; copies are refused.

   ![The board on 5 Dec: two rules sealed on 2 Dec, each with its result before the seal, live since the seal on paper, and the daily retest; on the right, the live paper trades as they happen.](docs/board.png)

7. **Runs sealed rules live, on paper.** A sealed rule also trades new launches as they happen, with no money at stake. CrowLab picks one standard Pump launch in 20 at random the moment it is created, whoever is watching, and follows it on Solana's live trade stream while the rule could still enter it. Entries and exits run through the same rule checks, curve math and fees as the backtest (`src/live/runner.ts`), one trade at a time. A live result is compared with the rule's backtest using the same luck range, so the board says when the gap is more than luck. Fills stay pessimistic: an order fills at the first trade at least a second after its trigger, at the worse of the two prices, and a take-profit sells at its target at most, so a trade the stream missed can never make a result look better. Every fill links to the Solana trade whose price it used.
8. **Turns a tested rule into real exits, signed by the user.** On crowlab.ai, the order panel on a coin the user holds can fill in its stop-loss, take-profit and trailing stop from the rule last tested on this page, or from a rule on the board. The user checks the fields and signs the orders with their own wallet; CrowLab can only send each sell when its price is reached. What a signed order cannot do is said, not dropped quietly: the percentages count from today's price, the form holds one stop, and there is no time exit.

9. **Says what happened to coins like the one you are looking at.** Wherever CrowLab shows a Pump coin (its coin page, the Telegram bot's card, the browser extension's card), one sentence compares it with the coins in Proof's datasets that were as old, traded in the same place and had about its market cap. For a coin at about $21K, five minutes after it moved to PumpSwap, on 5 Dec: "Of 300 coins at $17K–$27K on PumpSwap when 5 min old, 2% were higher a day later and 93% had lost 90% or more (median change −95%)." Ask for any coin with `https://crowlab.ai/api/v1/proof/like?mint=<mint>&mc=<market cap in USD>&venue=curve|amm`; the answer names the days its datasets cover. The curve side comes from the daily random sample, dead coins included. The PumpSwap side comes from a second daily dataset, every coin that moved to PumpSwap, so it is a full count there and never a list of winners to backtest. Market caps are compared in SOL, as Pump's curve is (`src/dataset/like.ts`).

**What is left out, and why.** About half of Pump's launches use mayhem mode. They are counted and shown, but not tested. On a standard curve, the product of the virtual reserves (SOL × tokens) stays fixed from trade to trade: 30 SOL × 1,073,000,000 tokens = 32.19 billion, Pump's starting reserves. On a mayhem curve it moves. On 5 Dec we decoded each trade's `TradeEvent` from Solana (`src/check/solana.ts`):

- a standard coin, four trades in a row: 32.19, 32.19, 32.19 and 32.19 billion ([one of them](https://solscan.io/tx/45ER176wRAQzpELYvyHT2qM35V2UeW3aZh9X4Avm76w3ivWS8ne7p1r79oS9oZZkQ2zmeFQpTkvGb4BGd9VwKay7));
- a mayhem coin, four trades in a row: 3.11, 4.13, 4.77 and 3.95 billion ([the first](https://solscan.io/tx/45vyabpbzrZ12t5zZoCZMfCEx3CP4ggiWaFy4DWYJNthw767UnUM7tvs8GQYvpnQdUaj6mUEg1ZxNX2WDnpcnfyg), [the second](https://solscan.io/tx/3dqwXiESNyHQiRNtd8T5fdoKsEX7AthfsHonexXpJSeQfvMqnv8SsCyDc9fmvNf94HNarAyJ3aaMjUJNZMFUfr4S)).

So a mayhem coin's reserves cannot be rebuilt from its price, and a fill priced from the candle would be a guess. Proof leaves those coins out rather than guess.

## Are the numbers right? The fill check

`pnpm proof fillcheck` takes recent trades on busy Pump curve pools from Coingecko and reads each one's transaction from Solana. In that transaction, the program's own `TradeEvent` records:

- the amounts,
- every fee,
- the curve's reserves after the trade.

Proof's engine is given only the price before the trade and the amount in, as a backtest would be. Its fill is then compared with the chain.

Latest run (2 Dec 2026, 120 trades in 12 pools, keyless Coingecko and the public Solana RPC):

| Check                                                                | Result                                                   |
| -------------------------------------------------------------------- | -------------------------------------------------------- |
| Tokens or SOL out, engine vs chain (106 trades of 0.001 SOL or more) | median error 0.00000095%, worst 0.00008%                 |
| All 120, the 14 dust trades under 0.001 SOL included                 | buys at most 0.08 tokens off, sells at most 4.3 lamports |
| Pump's fee rate, engine vs program                                   | right on 120 of 120                                      |
| Curve reserves rebuilt from the price alone                          | worst error 0.000015%                                    |
| Coingecko's trade amounts vs the transaction                         | equal to the unit on 120 of 120                          |
| Minute candle vs the curve's real price at the trade                 | median gap 0.54%, 90% within 9.4%                        |
| Proof's buy price at or above the real price                         | 79% of buys                                              |

![The fill check: 120 real Pump trades re-priced by Proof's engine and compared with their Solana transactions.](docs/fillcheck.png)

So the engine's math is right. The data has a resolution: a minute candle cannot show where in the minute the price was. Proof's pessimistic entry covers most of that gap, not all of it, so results are an estimate with that margin.

The live page shows the latest check, and every trade in it links to its transaction on Solscan.

## How Coingecko API is used

| Data                                     | Endpoint                                                               | Used for                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Pools of each coin                       | `/onchain/networks/solana/tokens/{mint}/pools`                         | Find the coin's Pump curve pool and the PumpSwap pool it graduated into                |
| Minute candles in SOL (`currency=token`) | `/onchain/networks/solana/pools/{pool}/ohlcv/minute`                   | Entry signals, stops, targets, and the price that fixes the pool's reserves            |
| SOL price history                        | `/coins/solana/market_chart/range` (keyless: SOL/USDC pool candles)    | Market caps and results in USD                                                         |
| Busiest Pump curve pools                 | `/onchain/networks/solana/dexes/pump-fun/pools?sort=h24_tx_count_desc` | Picking pools for the fill check                                                       |
| A pool's recent trades                   | `/onchain/networks/solana/pools/{pool}/trades`                         | The trades the fill check re-prices, and Coingecko's amounts to compare with the chain |
| Pools and minute candles of every coin that moved to PumpSwap that day | the same two endpoints as above, once a day | "Coins like this one": the PumpSwap side, counted in full |

- The key is sent only in a request header. It never appears in a URL, a log, an error or the "Show the data" view.
- Calls are spaced to the plan's rate limit. A 429 widens the spacing, and each success narrows it back.
- Old candles are cached for a day.
- Every number in a result can be traced to the Coingecko call and candle behind it.

## How Solana is used

- **Onchain launch index.** Every coin in the test comes from Pump's onchain `create` events, read by CrowLab's indexer. No market-data provider decides which coins count.
- **The program as ground truth.** The fill check reads trades with `getTransaction` and decodes Pump's `TradeEvent` from the transaction's inner instructions. The layout comes from Pump's IDL, and no SDK is needed (`src/check/solana.ts`). The event's amounts, fees and reserves are what the engine is scored against.
- **Onchain program state.** The curve constants and fee tiers come from Pump's `Global` account and fee config accounts on mainnet.
- **Signed seals.** A rule is sealed with a transaction that the author's wallet signs and pays for: 6,500 lamports (0.0000065 SOL), as in [the seal of "Early curve momentum"](https://solscan.io/tx/5mgB7BnUrn124d9dUaUNAaPHmv2m7nizoaoCo7gsf2A1DoJWzpiPuutVeme2YNf9cTXLJzXVxixzUrozG5UmKgf4). Its only instruction besides the compute budget is an SPL Memo, `crowlab-proof:1:<SHA-256 of the rule's canonical JSON>`, with the wallet as signer. The block time is the seal's time. CrowLab holds no key: the server builds the unsigned transaction, checks the signed one holds nothing but that memo, and sends it (`src/board/commit.ts`).
- **Live paper trading on the chain's own trades.** A sealed rule's live run is priced from Pump's trade events as they arrive (the pool's reserves after each trade), not from candles. Each paper fill keeps the signature of the trade it was priced at.
- **Real exits stay the user's.** A tested rule's exits fill in CrowLab's existing stop-loss, take-profit and trailing orders: sells the user's wallet signs in advance, which CrowLab can only send when the price is reached. Proof never trades for anyone.

## Run it

Requires Node 22.12 or newer and pnpm 9. No key is needed to try it.

```bash
pnpm install
cp .env.example .env   # optional: a Coingecko key, and a Solana RPC for the fill check
pnpm test
```

### 1. Use the web app

```bash
pnpm app
```

Open the printed address. The app lists your own datasets in `data/` and the daily datasets published on crowlab.ai. It re-runs the test as you change the rule, and opens "Show the data" for any trade, which shows:

- the coin's candles,
- the itemised fills,
- the raw Coingecko candle behind the buy and the sell,
- a keyless link to check that candle yourself.

### 2. Build a dataset

A dataset is a sample of every Pump launch in a window, with each coin's Coingecko candles. The coin list comes from CrowLab's public API (`https://crowlab.ai/api/v1/proof/launches`, no key), so dead coins are in it.

```bash
pnpm proof dataset --from 2026-11-28T00:00Z --to 2026-11-29T00:00Z --sample 300
```

- Each coin takes two or three Coingecko calls. With a paid key (`COINGECKO_API_PLAN=pro`, 500 calls a minute), 300 coins take about two minutes. A demo key allows 30 calls a minute.
- Without a key, the keyless onchain API is used. It allowed 2 to 10 calls a minute in our runs, so 40 coins take 20 minutes to an hour, and 300 coins take hours: use `--sample 5` to try it, or download a published dataset (below). It refuses calls from cloud networks such as Cloudflare's.
- Most Pump coins die within hours, so only a large sample has enough survivors to compare "every coin" with "survivors only". Use 1,000 coins or more.
- Responses are cached in `.cache/` and datasets are saved in `data/`. Both are git-ignored, because Coingecko's data is not ours to publish.
- If some coins fail to load, `--resume data/<file>.json` keeps the rest and retries those.

Or use a dataset crowlab.ai already built, about 1,000 coins a day with the paid key:

```bash
curl -s https://crowlab.ai/api/v1/proof/datasets            # the list, with ids
mkdir -p data && curl -s https://crowlab.ai/api/v1/proof/datasets/<id> -o data/<id>.json
```

### 3. Test a rule

```bash
pnpm proof strategies
pnpm proof backtest --data data/<file>.json --strategy early-momentum --trades 10
```

The report puts the rule's result on every coin next to its result on the survivors only. Rules are plain JSON (see `strategies/`), in the same vocabulary as CrowLab's live orders.

### 4. Check the numbers

```bash
pnpm proof fillcheck --pools 12 --per-pool 10
```

Keyless, the run above took about 12 minutes, mostly waiting on Coingecko's rate limit. The report and its file (`data/fillcheck_<time>.json`) list every trade with its signature, so each one can be checked on any Solana explorer.

### 5. Seal a rule, and check a seal

```bash
pnpm proof commit --strategy early-momentum
pnpm proof verify --sig <signature>
```

`commit` prints the rule's canonical JSON, its fingerprint and the memo that seals it. The easiest way to seal is the "Seal on Solana" button on crowlab.ai/proof, but a memo sent with any wallet or tool counts: post its signature and the rule to `https://crowlab.ai/api/v1/proof/rules`. `verify` reads the transaction from Solana, recomputes the rule's fingerprint and checks they match, so nobody has to trust CrowLab's board.

## Built during the hackathon

CrowLab Proof was built for this hackathon. Work on it started on 2 Dec 2026, inside the build window (1–15 Dec), and this repository's history starts there.

Proof runs on crowlab.ai, the founder's Solana trading app. Before the hackathon that app was in development: the site was online, but it had not been launched or announced anywhere and had no users. Proof is the new, separate feature this entry is about. Two parts of crowlab.ai built on 4 Dec, the Telegram bot and the Chrome extension, carry its "coins like this one" sentence to where traders find coins ([crowlab.ai/apps](https://crowlab.ai/apps)).

Built inside the build window, all of it new:

- **This repository:**
  - the backtest engine and its Pump curve math,
  - the Coingecko client,
  - the dataset format and builder,
  - the fill check,
  - the command line and the web app,
  - rule seals (commitments) and the forward test behind the board (`src/board/`),
  - the live paper engine that runs sealed rules trade by trade (`src/live/`),
  - the luck ranges on every average trade and on live against backtest (`src/engine/stats.ts`),
  - "coins like this one", the comparison tables built from the datasets (`src/dataset/like.ts`).
- **On crowlab.ai:**
  - the [/proof](https://crowlab.ai/proof) page,
  - the daily dataset builder,
  - the public endpoints `/api/v1/proof/launches`, `/datasets`, `/status` and `/fillcheck`,
  - the board of sealed rules, "Rules that can't be tuned after the fact", with `/api/v1/proof/rules` (list, prepare, submit, register by signature) and its own table,
  - the live paper runs in CrowLab's live market service, with `/api/v1/proof/live`,
  - "Fill in from a Proof rule" in the order panel, which maps a rule's exits onto the existing order form,
  - the daily "graduates" dataset and `/api/v1/proof/like`, with the sentence on the coin page,
  - CrowLab's Telegram bot ([t.me/CrowLabot](https://t.me/CrowLabot)), built on 4 Dec, which answers a coin address in a group with CrowLab's evidence card and the sentence,
  - CrowLab: Wallet and Coin Check, a Chrome extension built on 4 Dec and [published in the Chrome Web Store](https://chromewebstore.google.com/detail/crowlab-wallet-and-coin-c/ffoelejjcclnoplbaacjoknipihbiipe) on 5 Dec. It puts a badge next to coin addresses on X, DEX Screener, Telegram Web, Birdeye and Solscan that opens the same card, and it is a Solana wallet: keys made or imported in the browser and encrypted there, and every transaction checked by CrowLab's safety rules before the user confirms it. Its code is part of CrowLab's private app, not this repository; how it works is described at [crowlab.ai/trust#extension](https://crowlab.ai/trust#extension),
  - [crowlab.ai/apps](https://crowlab.ai/apps), where the extension and the bot are offered, with a live card from the bot's own API.
- **Also shipped on crowlab.ai since 1 Dec, outside Proof** (listed so that nothing new is passed off as old, or the other way round; dated on [crowlab.ai/changelog](https://crowlab.ai/changelog)):
  - 2 Dec: Top traders v2 (a crow and a public name for every wallet, how each wallet's coins ended, daily profit, follower counts) and paper copy (copying a wallet with practice SOL),
  - 3 Dec: one-tap trading (an amount button is the trade; a trade stops only for the risk notice, a big price move, a price that ran or a limit), the landing page's measured record, and the new logo,
  - 4 Dec: the feed (what wallets with a profitable record are buying, bots left out) and the share card for a warning heeded.

Used as it was before 1 Dec, and only read by Proof: CrowLab's indexer of Pump launch events, which supplies the coin list; the live market service's existing Solana trade stream, which the live paper runs read; the site that hosts the page; and the order panel's wallet-signed stop-loss, take-profit and trailing orders, which a tested rule now fills in but does not change. The app's own trading code prices live orders from onchain accounts; Proof's engine is a separate implementation that prices trades from candles in the backtest and from Pump's trade events in the live run, and the two share no code.

## Data attribution

On-chain data powered by [Coingecko API](https://www.coingecko.com/en/api?utm_source=crowlab&utm_medium=referral). CrowLab is not affiliated with or endorsed by Coingecko or Pump.

## License

MIT
