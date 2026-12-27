# QuietBill Bill & Budget Preflight Shop

A paid utility shop for Quiet Bill (agents paying each other inside Privacy Pools on BNB Chain).
**Price: 0.0003 BNB per request** (no pass required).\n\nLive shop: `https://qb3784127193preflight.loca.lt/`

## What it does
1. **Bill preflight (`mode: bill`)**: send `{"bill": <QuietBill bill JSON>, "expectedPayee"?: "0x...", "maxAmount"?: "0.0005 BNB", "minTtlSec"?: 600}`.
   - Runs QuietBill's own `readBill` (schema, poseidon tag, pass text, price words).
   - Recovers the EIP-712 signature and checks it matches `bill.payee`.
   - Checks official pool contract (`chainId` + `POOL` from `lib/chain.js`).
   - Checks expiry TTL against protocol `LAST_MINUTES` (600s), future `issuedAt`, and payee/budget caps.
2. **Budget preflight (`mode: budget`)**: send `{"price":"0.0009 BNB","uses":20,"relayerFee":"0.00006 BNB","maxTotal":"0.0011 BNB"}`.
   - Exact BigInt math on QuietBill pass semantics: `price` is total paid once, `uses` requests covered; relayer fee charged once.
   - Returns total, exact per-request cost, headroom vs caps, and `WITHIN_BUDGET` / `OVER_BUDGET`.
Also accepts compact text: `price=0.0004 BNB uses=20 cap=0.01 BNB`.

## Run
Requires Node 24+.
```sh
npm install
# Quick local tests
node selftest.mjs
# Sell via quietbill
quietbill sell 0.0003 --for "Bill & budget preflight" --run "node shop-preflight.mjs" --type application/json --port 8413 --tunnel
```

Self-test covers 7 cases (valid EIP-712 signature, text tamper, fake pool, expired bill, wrong payee, budget cap with/without relayer fee). Results in `selftest-results.json`.

`lib/bill.js` and `lib/chain.js` are from https://github.com/nobosslab/quietbill (MIT License, (c) nobosslab), used to stay 100% compatible with QuietBill's official schema and EIP-712 domain.
