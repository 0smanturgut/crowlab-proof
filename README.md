# CrowLab Proof

**Memecoin backtests lie, because they only look at the coins that survived. CrowLab Proof tests a trading rule on every coin, dead ones included.**

Built for Long Tail, the Coingecko API × Superteam hackathon on Solana, in the Trading & Financial Markets track.

> Status (2 Dec 2026): the engine, the Coingecko client and the history loader are built and tested. The web app, the live page on crowlab.ai and the demo video are in progress.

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

## What is new since 1 Dec 2026

CrowLab (crowlab.ai) existed before the hackathon. Everything in this repository was written from 1 Dec 2026 onwards. In the CrowLab monorepo it lives in `proof/`; the last commit before the hackathon is tagged `pre-longtail`.

## Data attribution

On-chain data powered by [Coingecko API](https://www.coingecko.com/en/api?utm_source=crowlab&utm_medium=referral). CrowLab is not affiliated with or endorsed by Coingecko.

## License

MIT
