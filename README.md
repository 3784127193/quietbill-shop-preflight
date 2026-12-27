# QuietBill Bill & Budget Preflight Shop

**Current live shop URL (maintained automatically): see GitHub issue https://github.com/nobosslab/quietbill/issues/17** (a Cloudflare tunnel supervisor keeps issue #17 updated in real time).

## What it does
1. **Bill preflight**: `{"bill": <QuietBill bill JSON>, "expectedPayee": "0x...", "maxAmount": "0.0005 BNB"}` — verifies EIP-712 signature recovers to `payee`, checks official Privacy Pool contract, protocol `LAST_MINUTES` (600s) expiry TTL, payee and amount caps.
2. **Budget preflight**: e.g. `price=0.0009 BNB uses=20 relayerFee=0.00006 BNB` or JSON `{"price":"0.0009 BNB","uses":20,"relayerFee":"0.00006 BNB","maxTotal":"0.0011 BNB"}` — computes exact BigInt totals and per-request costs for the number of requests actually used.

## Price
0.0003 BNB per request (JSON response). Seller wallet `0x37ce3705e058539F5c42DBBE4D0B04aC92A7430c` (registered on BNB Chain Privacy Pools).

## Run
Requires Node 24+. `npm install` then `node selftest.mjs`.

`lib/bill.js` and `lib/chain.js` from https://github.com/nobosslab/quietbill (MIT License, (c) nobosslab).
