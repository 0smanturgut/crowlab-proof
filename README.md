# CrowLab Proof

**Memecoin backtests lie, because they only look at the coins that survived. CrowLab Proof tests a trading rule on every coin, dead ones included.**

Built for Long Tail, the Coingecko API × Superteam hackathon on Solana, in the Trading & Financial Markets track.

> Status (2 Dec 2026): the engine, the Coingecko client, the dataset builder, the command line and the web app are built and tested. The live page on crowlab.ai, arming a rule as live orders and the demo video are in progress.

## The problem

Most memecoins on Solana die within hours. A rule like "buy when the market cap passes $6k, sell at 2x or −35%" looks great when you test it on coins that are still trading, because the coins that went to zero are no longer in the list you test on. That is survivorship bias, and it is why most backtests of memecoin strategies are fiction.

## What Proof does

1. **Tests on the graveyard too.** The coin list is every launch in the period, taken from CrowLab's own index of Pump's onchain launch events. A coin is in the list whether it lived or died. Prices come from Coingecko's onchain candles.
2. **Gets the fills right.**
   - Reserves are rebuilt from the price alone, because a Pump bonding curve is a constant product on virtual reserves. Every simulated buy and sell is therefore priced to the token: the unit tests match Pump's own SDK to 1 part in 10 million.
   - CrowLab's 0.8% fee, Pump's fee, PumpSwap's tiered fees (read from chain), the network fee and price impact are all itemised on every trade.
3. **Fills pessimistically.**
   - Entry is at the signal candle's close, or at the next minute's open if that is higher.
   - When a candle touches both the stop and the target, the stop counts first.
   - A gap through the stop sells at the open.
   - A dead coin is valued at what selling it would really return.
4. **Shows the bias.** The same trades are summarised twice: on every coin, and on the survivors only. The difference is the part of the "edge" that was never there.
5. **Shows coverage.** Coins without candles are counted and shown, never dropped quietly.

## How Coingecko API is used

| Data                                     | Endpoint                                                            | Used for                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Pools of each coin                       | `/onchain/networks/solana/tokens/{mint}/pools`                      | Find the coin's Pump curve pool and the PumpSwap pool it graduated into     |
| Minute candles in SOL (`currency=token`) | `/onchain/networks/solana/pools/{pool}/ohlcv/minute`                | Entry signals, stops, targets, and the price that fixes the pool's reserves |
| SOL price history                        | `/coins/solana/market_chart/range` (keyless: SOL/USDC pool candles) | Market caps and results in USD                                              |

- The key is sent only in a request header. It never appears in a URL, a log, an error or the "Show the data" view.
- Calls are spaced to the plan's rate limit and retried on 429 with `Retry-After`.
- Old candles are cached for a day.
- Every number in a result can be traced to the Coingecko call and candle behind it.

## How Solana is used

- **Onchain launch index**: every coin in the test comes from Pump's onchain `create` events, read by CrowLab's indexer. The list is not filtered through a market-data provider's notion of which coins matter.
- **Onchain program state**: the curve constants and fee tiers come from Pump's `Global` account and fee config accounts on mainnet.
- **Execution** (in progress): on crowlab.ai a tested rule becomes live stop-loss, take-profit and trailing orders, signed by the user's own wallet.

## Run it

Requires Node 24+ and pnpm 9.

```bash
pnpm install
cp .env.example .env   # add your Coingecko API key, or leave it empty for keyless onchain data
pnpm test
```

### 1. Build a dataset

A dataset is a sample of every Pump launch in a window, with each coin's Coingecko candles. The coin list comes from CrowLab's public API (`https://crowlab.ai/api/v1/proof/launches`, no key), so dead coins are in it.

```bash
pnpm proof dataset --from 2026-11-28T00:00Z --to 2026-11-29T00:00Z --sample 300
```

- Each coin takes two or three Coingecko calls. With a paid key (`COINGECKO_API_PLAN=pro`, 500 calls a minute), 300 coins take about two minutes; a demo key allows 30 calls a minute.
- Without a key, the keyless onchain API is used. It allowed 5 to 10 calls a minute in our tests, so expect 30 to 60 minutes for 100 coins.
- Most Pump coins die within hours, so only a large sample has enough survivors to compare "every coin" with "survivors only": use 1,000 coins or more.
- Responses are cached in `.cache/` and datasets saved in `data/`. Both are git-ignored, because Coingecko's data is not ours to publish.
- If some coins fail to load, `--resume data/<file>.json` keeps the rest and retries those.

### 2. Test a rule

```bash
pnpm proof strategies
pnpm proof backtest --data data/<file>.json --strategy early-momentum --trades 10
```

The report puts the rule's result on every coin next to its result on the survivors only. Rules are plain JSON (see `strategies/`), in the same vocabulary as CrowLab's live orders.

### 3. Use the web app

```bash
pnpm app
```

Open the printed address. The app lists the datasets in `data/`, re-runs the test as you change the rule, and opens "Show the data" for any trade: the coin's candles, the itemised fills, the raw Coingecko candle behind the buy and the sell, and a keyless link to check that candle yourself.

## What is new since 1 Dec 2026

CrowLab (crowlab.ai) existed before the hackathon. Everything in this repository was written from 1 Dec 2026 onwards. In the CrowLab monorepo it lives in `proof/`; the last commit before the hackathon is tagged `pre-longtail`.

## Data attribution

On-chain data powered by [Coingecko API](https://www.coingecko.com/en/api?utm_source=crowlab&utm_medium=referral). CrowLab is not affiliated with or endorsed by Coingecko.

## License

MIT
