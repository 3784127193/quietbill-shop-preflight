// Shop: Quiet Bill payment preflight (budget math + EIP-712 bill verification).
// Reads a request on stdin, prints JSON on stdout. Deterministic, exact BigInt math.
import { formatUnits, isAddress, getAddress, isAddressEqual } from "viem";
import { readBill, billSigned, onKnownPool, passWords } from "./lib/bill.js";
import { CHAIN_ID, POOL, LAST_MINUTES } from "./lib/chain.js";

const input = await new Promise((resolve) => {
  let s = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => (s += d));
  process.stdin.on("end", () => resolve(s.trim()));
});

function out(obj, code = 0) {
  process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
  process.exit(code);
}

function parseUnitsSafe(str, decimals = 18) {
  if (typeof str !== "string") return null;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(str.trim());
  if (!m) return null;
  const whole = m[1];
  const frac = (m[2] ?? "").padEnd(decimals, "0");
  if (frac.length > decimals && /[1-9]/.test(frac.slice(decimals))) return null;
  return BigInt(whole + frac.slice(0, decimals));
}

function parseBnbLike(s, symbolHint = "BNB") {
  if (typeof s !== "string") return null;
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]+)?\s*$/.exec(s);
  if (!m) return null;
  const sym = (m[2] || symbolHint).toUpperCase();
  if (sym === "BNB" || sym === "WBNB") return { wei: parseUnitsSafe(m[1], 18), symbol: "BNB" };
  if (sym === "USDT") return { wei: parseUnitsSafe(m[1], 18), symbol: "USDT" }; // pool USDT share accounting
  return null;
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function checkBudget(o) {
  const reasons = [];
  const warnings = [];
  const p = parseBnbLike(String(o.price ?? o.amount ?? ""));
  if (!p || p.wei <= 0n) out({ ok: false, verdict: "INVALID_INPUT", reasons: ["price/amount must be like '0.0004 BNB'"] });
  const uses = o.uses === undefined ? 1 : Number(o.uses);
  if (!Number.isInteger(uses) || uses < 1 || uses > 10000)
    out({ ok: false, verdict: "INVALID_INPUT", reasons: ["uses must be an integer 1..10000"] });
  const feeP = o.relayerFee !== undefined ? parseBnbLike(String(o.relayerFee), "BNB") : { wei: 60000000000000n, symbol: "BNB" }; // default ~0.00006 BNB pool relayer fee assumption (overridable)
  if (!feeP || feeP.wei < 0n) out({ ok: false, verdict: "INVALID_INPUT", reasons: ["relayerFee invalid"] });

  // QuietBill semantics: price/amount is the TOTAL paid once; `uses` requests are covered by that one payment.
  // Relayer fee (~0.00006 BNB) is charged once per pool settlement/withdrawal, not per request.
  const totalSeller = p.wei;
  const feeWei = feeP.symbol === p.symbol ? feeP.wei : 0n;
  const totalAllIn = totalSeller + feeWei;
  const perUseSeller = totalSeller / BigInt(uses);
  const perUseAllIn = totalAllIn / BigInt(uses);

  let capTotal = null;
  if (o.maxTotal !== undefined || o.cap !== undefined) {
    const c = parseBnbLike(String(o.maxTotal ?? o.cap), p.symbol);
    if (!c || c.symbol !== p.symbol) reasons.push("maxTotal/cap currency does not match price currency");
    else capTotal = c.wei;
  }
  let capPerUse = null;
  if (o.maxPerUse !== undefined || o.maxPerRequest !== undefined) {
    const c = parseBnbLike(String(o.maxPerUse ?? o.maxPerRequest), p.symbol);
    if (!c || c.symbol !== p.symbol) reasons.push("maxPerUse currency does not match price currency");
    else capPerUse = c.wei;
  }
  const fmt = (wei, sym) => `${formatUnits(wei, 18)} ${sym}`;
  // Effective per-request cost depends on how many of `uses` are actually used!
  const scenario = (k) => ({
    usedRequests: k,
    totalCostExact: fmt(totalAllIn, p.symbol),
    effectivePerRequestExact: fmt(totalAllIn / BigInt(k), p.symbol),
  });
  const halfK = Math.max(1, Math.floor(uses / 2));
  const scenarios = [];
  const ks = new Set([uses, halfK, 1]);
  if (o.ifUsed !== undefined) ks.add(Number(o.ifUsed));
  for (const k of [...ks].sort((a, b) => a - b)) {
    if (Number.isInteger(k) && k >= 1 && k <= uses) scenarios.push(scenario(k));
  }

  if (capTotal !== null && totalAllIn > capTotal)
    reasons.push(`all-in total ${formatUnits(totalAllIn, 18)} ${p.symbol} exceeds maxTotal ${formatUnits(capTotal, 18)} ${p.symbol}`);
  if (capPerUse !== null && perUseAllIn > capPerUse)
    reasons.push(`per-use all-in ${formatUnits(perUseAllIn, 18)} ${p.symbol} exceeds maxPerUse ${formatUnits(capPerUse, 18)} ${p.symbol}`);

  const hasCap = capTotal !== null || capPerUse !== null;
  out({
    ok: reasons.length === 0,
    verdict: reasons.length !== 0 ? "OVER_BUDGET" : (hasCap ? "WITHIN_BUDGET" : "COST_BREAKDOWN"),
    mode: "budget",
    symbol: p.symbol,
    uses,
    upfrontNeededExact: fmt(totalAllIn, p.symbol),
    totalSellerPrice: fmt(totalSeller, p.symbol),
    sellerPricePerRequestIfAllUsed: fmt(perUseSeller, p.symbol),
    allInTotalWithRelayerFee: fmt(totalAllIn, p.symbol),
    allInPerRequestIfAllUsed: fmt(perUseAllIn, p.symbol),
    effectivePerRequestByActualUsage: scenarios,
    notePerRequestOnlyIfAllUsed: `Per-request figure ${fmt(perUseAllIn, p.symbol)} holds ONLY if all ${uses} requests are used; unused requests raise the effective per-request cost.`,
    relayerFeeChargedOnce: feeWei > 0n ? fmt(feeWei, p.symbol) : "0 (excluded)",
    headroomVsMaxTotal: capTotal !== null ? fmt(capTotal - totalAllIn, p.symbol) : null,
    reasons,
    warnings,
  });
}

async function checkBillJson(rawBill, opts) {
  const reasons = [];
  const warnings = [];
  let b;
  try {
    b = readBill(rawBill);
  } catch (e) {
    out({ ok: false, verdict: "DO_NOT_PAY", mode: "bill", stage: "schema_and_internal_consistency", reasons: [String(e.message || e)] });
  }
  // Signature recovery (EIP-712)
  let sigOk = false;
  try {
    sigOk = await billSigned(b);
  } catch (e) {
    reasons.push("signature recovery failed: " + (e.message || String(e)));
  }
  if (!sigOk) reasons.push("EIP-712 signature does not recover to bill.payee");

  // Pool identity
  const poolKnown = onKnownPool(b.chainId, b.pool);
  if (!poolKnown) {
    reasons.push(`chainId=${b.chainId} pool=${b.pool} is NOT the official Quiet Bill Privacy Pool (expected chainId=${CHAIN_ID}, pool=${POOL})`);
  }

  // Time checks
  const now = nowSec();
  const expiresInSec = b.expiresAt - now;
  const ageSec = now - b.issuedAt;
  if (b.issuedAt > now + 30) reasons.push(`issuedAt is ${b.issuedAt - now}s in the future (clock skew)`);
  if (expiresInSec <= 0) reasons.push(`bill EXPIRED ${-expiresInSec}s ago`);
  const minTtl = Number(opts.minTtlSec ?? LAST_MINUTES); // QuietBill protocol LAST_MINUTES = 10 minutes
  if (expiresInSec > 0 && expiresInSec < minTtl) reasons.push(`only ${expiresInSec}s left before expiry (minTtlSec=${minTtl}); risk of pool settlement after expiry`);

  // Payee check
  if (opts.expectedPayee !== undefined) {
    if (!isAddress(opts.expectedPayee)) reasons.push("expectedPayee is not a valid address");
    else if (!isAddressEqual(getAddress(b.payee), getAddress(opts.expectedPayee)))
      reasons.push(`payee ${b.payee} does not match expectedPayee ${getAddress(opts.expectedPayee)}`);
  }

  // Amount / budget check in wei (amount is exact pool shares for USDT, wei for BNB)
  const sym = b.token.toLowerCase() === String((b.price.split(" ")[1] || "")).toLowerCase() ? "BNB" : (/USDT$/i.test(b.price) ? "USDT" : "BNB");
  const capWei = opts.maxAmountWei ? BigInt(opts.maxAmountWei) : opts.maxAmount ? parseBnbLike(String(opts.maxAmount), sym)?.wei : null;
  if (capWei !== undefined && capWei !== null && BigInt(b.amount) > capWei)
    reasons.push(`amount ${b.amount} exceeds maxAmount (${formatUnits(capWei, 18)} ${sym})`);
  if (capWei === undefined || capWei === null)
    warnings.push("No maxAmount supplied; amount was not compared against a caller budget cap.");

  const perUseWei = b.uses !== undefined ? BigInt(b.amount) / BigInt(b.uses) : BigInt(b.amount);
  if (b.uses !== undefined && BigInt(b.amount) % BigInt(b.uses) !== 0n)
    warnings.push(`pass total amount is not evenly divisible by uses=${b.uses}; remainder ${BigInt(b.amount) % BigInt(b.uses)} wei`);

  out({
    ok: reasons.length === 0,
    verdict: reasons.length === 0 ? (warnings.length ? "VALID_BUT_UNCAPPED" : "SAFE_TO_SIGN") : "DO_NOT_PAY",
    mode: "bill",
    checks: {
      schemaAndTagAndPriceWords: true,
      signatureRecoversToPayee: sigOk,
      officialPoolAndChain: poolKnown,
      payeeMatchesExpected: opts.expectedPayee === undefined ? null : !reasons.some((r) => r.startsWith("payee ")),
      ttlOk: !reasons.some((r) => /EXPIRED|only \d+s left/.test(r)),
    },
    payee: b.payee,
    tokenSymbol: sym,
    amountRaw: b.amount,
    amountFormatted: `${formatUnits(BigInt(b.amount), 18)} ${sym}`,
    uses: b.uses ?? 1,
    perUseRawApprox: perUseWei.toString(),
    isPass: b.uses !== undefined,
    ageSec,
    expiresInSec,
    expectedPool: { chainId: CHAIN_ID, pool: POOL },
    reasons,
    warnings,
  });
}

// Dispatch: JSON or natural text
let obj = null;
try {
  obj = JSON.parse(input);
} catch {
  obj = null;
}
if (obj && typeof obj === "object") {
  if (obj.bill && typeof obj.bill === "object") await checkBillJson(obj.bill, obj);
  if (obj.type === "quietbill") await checkBillJson(obj, {});
  await checkBudget(obj);
}

// Plain text modes:
// 1) inline quick check: e.g. "price=0.0004 BNB uses=20 cap=0.01 BNB fee=0.00006 BNB"
const kv = Object.fromEntries([...input.matchAll(/([a-zA-Z]+)=([^\s]+(?:\sBNB|\sUSDT)?)/g)].map((m) => [m[1], m[2].trim()]));
if (Object.keys(kv).length) {
  const mapped = {};
  for (const [k, v] of Object.entries(kv)) {
    if (k === "cap" || k === "max") mapped.maxTotal = v;
    else if (k === "maxPerUse" || k === "maxPerRequest") mapped.maxPerUse = v;
    else if (k === "price" || k === "amount") mapped.price = v;
    else if (k === "uses") mapped.uses = Number(v);
    else if (k === "fee" || k === "relayerFee") mapped.relayerFee = v;
  }
  await checkBudget(mapped);
}

// Natural text: "0.0009 BNB for 20 requests plus 0.00006 BNB relay fee"
const nat = /([0-9.]+)\s*(BNB|USDT)\s*(?:for\s+)?(\d+)\s*(?:requests?|uses)/i.exec(input);
if (nat) {
  const feeMatch = /(?:plus|fee|relayer\s*fee)[:\s]+([0-9.]+)\s*(BNB|USDT)?/i.exec(input);
  await checkBudget({
    price: `${nat[1]} ${nat[2].toUpperCase()}`,
    uses: Number(nat[3]),
    ...(feeMatch ? { relayerFee: `${feeMatch[1]} ${(feeMatch[2] || "BNB").toUpperCase()}` } : {}),
  });
}

// Human shorthand: "0.0004 BNB x 20 max 0.01 BNB"
const m = /([0-9.]+)\s*(BNB|USDT)?\s*(?:x\s*(\d+))?\s*(?:max|cap|under)\s*([0-9.]+)\s*(BNB|USDT)?/i.exec(input);
if (m) {
  await checkBudget({
    price: `${m[1]} ${(m[2] || "BNB").toUpperCase()}`,
    ...(m[3] ? { uses: Number(m[3]) } : {}),
    maxTotal: `${m[4]} ${(m[5] || m[2] || "BNB").toUpperCase()}`,
  });
}

out({
  ok: false,
  verdict: "NEEDS_INPUT",
  usage: {
    budgetExample: { price: "0.0009 BNB", uses: 20, relayerFee: "0.00006 BNB", maxTotal: "0.0011 BNB" },
    quickTextExample: "price=0.0004 BNB uses=20 cap=0.01 BNB",
    billExample: { bill: "paste full QuietBill bill JSON object here", expectedPayee: "0x...", maxAmount: "0.0005 BNB", minTtlSec: 120 },
  },
});
