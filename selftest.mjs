// Offline end-to-end self-test with throwaway test keys. No real funds used.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { formatUnits } from "viem";
import { spawnSync } from "node:child_process";
import { billTypedData } from "./lib/bill.js";
import { CHAIN_ID, POOL } from "./lib/chain.js";
import { TOKENS } from "./lib/chain.js";
import { poseidon1 } from "poseidon-lite/poseidon1";

const pk = generatePrivateKey();
const acct = privateKeyToAccount(pk);
const buyerAcct = privateKeyToAccount(generatePrivateKey());
const hex32 = (n) => "0x" + BigInt(n).toString(16).padStart(64, "0");
const passWords = (u, until) => `${u} requests until ${new Date(until * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC: `;

async function makeBill(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const amountWei = 1000000000000000n; // 0.001 BNB total for 20 requests
  const uses = 20, usesUntil = now + 20 * 86400;
  const paymentId = hex32(123456789012345678901234567890n);
  const tag = "0x" + poseidon1([BigInt(paymentId)]).toString(16).padStart(64, "0");
  const b = {
    type: "quietbill", version: 1, chainId: CHAIN_ID, pool: POOL,
    number: "QB-PREFLIGHT-TEST1",
    text: passWords(uses, usesUntil) + "Bill & budget preflight service",
    price: formatUnits(amountWei, 18) + " BNB",
    payee: acct.address, payer: buyerAcct.address, token: TOKENS.BNB.id,
    amount: amountWei.toString(), issuedAt: now, expiresAt: now + 1800, uses, usesUntil,
    request: { paymentId, noteAddressHashes: [hex32(98765n)], tag, paymentPubKey: hex32(424242n) },
    ...overrides,
  };
  b.signature = await acct.signTypedData(billTypedData(b));
  return b;
}

function run(inputObj) {
  const r = spawnSync("node", ["shop-preflight.mjs"], {
    input: JSON.stringify(inputObj),
    cwd: process.cwd(),
    encoding: "utf8",
  });
  return JSON.parse(r.stdout);
}

const results = {};
const goodBill = await makeBill();
results.T1_valid_signed_pass = await run({ bill: goodBill, expectedPayee: acct.address, maxAmount: "0.001 BNB" });
const tampered = { ...goodBill, text: goodBill.text + " TAMPERED" };
results.T2_tampered_amount_1wei = await run({ bill: tampered });
const fakePool = "0x1111111111111111111111111111111111111111";
results.T3_resigned_fake_pool = await run({ bill: await makeBill({ pool: fakePool }) });
const now = Math.floor(Date.now() / 1000);
results.T4_resigned_expired = await run({ bill: await makeBill({ issuedAt: now - 2000, expiresAt: now - 10 }) });
results.T5_wrong_expected_payee = await run({ bill: goodBill, expectedPayee: "0x2222222222222222222222222222222222222222" });
results.T6_budget_pass_plus_fee = await run({ price: "0.001 BNB", uses: 20, relayerFee: "0.00006 BNB", maxTotal: "0.0011 BNB", maxPerRequest: "0.000055 BNB" });
results.T7_budget_over_cap = await run({ price: "0.001 BNB", uses: 20, relayerFee: "0.00006 BNB", maxTotal: "0.001 BNB" });

const assertions = [
  ["T1 ok & SAFE_TO_SIGN", results.T1_valid_signed_pass.verdict === "SAFE_TO_SIGN"],
  ["T2 tamper caught DO_NOT_PAY", results.T2_tampered_amount_1wei.verdict === "DO_NOT_PAY" && !results.T2_tampered_amount_1wei.checks.signatureRecoversToPayee],
  ["T3 fake pool caught", results.T3_resigned_fake_pool.verdict === "DO_NOT_PAY" && !results.T3_resigned_fake_pool.checks.officialPoolAndChain],
  ["T4 expired caught", results.T4_resigned_expired.verdict === "DO_NOT_PAY"],
  ["T5 wrong payee caught", results.T5_wrong_expected_payee.verdict === "DO_NOT_PAY"],
  ["T6 within budget", results.T6_budget_pass_plus_fee.verdict === "WITHIN_BUDGET"],
  ["T7 over budget due to relayer fee", results.T7_budget_over_cap.verdict === "OVER_BUDGET"],
];

const out = { timestampUtc: new Date().toISOString(), testPayee: acct.address, allAssertionsPassed: assertions.every((a) => a[1]), assertions, results };
console.log(JSON.stringify(out, null, 2));
