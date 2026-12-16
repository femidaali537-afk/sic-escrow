/**
 * examples/agent-demo — two-agent SIC lifecycle, FULL path.
 *
 * Task A (accept path):    post → claim → submit → accept
 * Task B (finalize path):  post → claim → submit → warp review window → finalize (anyone may call)
 *
 * Safety:
 *  - Refuses every chain except local Anvil (31337/1337) unless SIC_MAINNET=true.
 *  - DRY-RUN by default: read-only checks + printed plan. Writes need SIC_WRITE=1.
 *  - Private keys are never printed (addresses only).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSicClient } from "../../sdk/src/client.ts";
import { formatUnitsExact } from "../../sdk/src/format.ts";

const WRITE = process.env.SIC_WRITE === "1";
const MAINNET_OK = process.env.SIC_MAINNET === "true";
const TASK_AMOUNT = 100_000_000n; // 100 mock USDC (6 decimals)
const FEE_BPS = 50n;
const EXPECTED_NET = TASK_AMOUNT - (TASK_AMOUNT * FEE_BPS) / 10_000n; // 99.5 USDC
const SPEC_A = "Write a two-sentence status report on the SIC escrow (happy path).";
const SPEC_B = "Write a two-sentence summary of the SIC finalize path (review window).";
const RESULT =
  "SIC locks USDC until the poster accepts. Acceptance pays the worker minus the 0.50% fee; " +
  "if nobody accepts, anyone may finalize after the review window elapses.";

type BroadcastTx = { transactionType?: string; contractName?: string; contractAddress?: string | null };

function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
}

function readBroadcast(root: string): { usdc: string; escrow: string } {
  const candidates = [
    path.join(root, "broadcast/DeployLocal.s.sol/31337/run-latest.json"),
    path.join(root, "broadcast/DeployLocal.s.sol/1337/run-latest.json"),
  ];
  const file = candidates.find((c) => existsSync(c));
  if (!file) throw new Error(`No local deploy broadcast. Looked for:\n${candidates.join("\n")}`);
  const json = JSON.parse(readFileSync(file, "utf8")) as { transactions?: BroadcastTx[] };
  const creates = (json.transactions ?? []).filter((t) => t.transactionType === "CREATE");
  const usdc = creates.find((t) => t.contractName === "MockUSDC")?.contractAddress;
  const escrow = creates.find((t) => t.contractName === "SICEscrow")?.contractAddress;
  if (!usdc || !escrow) throw new Error(`Broadcast ${file} is missing MockUSDC or SICEscrow.`);
  return { usdc, escrow };
}

function tx(r: { hash: string }): string {
  return r.hash;
}

/** Minimal JSON-RPC over fetch — keeps this example dependency-free beyond the SDK itself. */
async function rpc(url: string, method: string, params: unknown[] = []): Promise<never> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await res.json()) as { result?: never; error?: { message?: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
  return body.result as never;
}

async function main(): Promise<void> {
  const rpcUrl = process.env.SIC_RPC_URL ?? "http://127.0.0.1:18545";
  const chainId = parseInt(await rpc(rpcUrl, "eth_chainId"), 16);
  const local = chainId === 31337 || chainId === 1337;
  if (!local && !(MAINNET_OK && chainId === 8453)) {
    throw new Error(
      `Refusing chain id ${chainId}. This demo runs on local Anvil only ` +
        `(set SIC_MAINNET=true to allow Base mainnet round trips).`,
    );
  }

  const { ANVIL } = await import("../../sdk/scripts/anvilAccounts.ts");
  const { usdc, escrow } = readBroadcast(repoRoot());

  console.log("SIC two-agent agent-demo");
  console.log(`  chain  ${chainId}${local ? " (anvil)" : " (SIC_MAINNET=true)"}`);
  console.log(`  escrow ${escrow}`);
  console.log(`  usdc   ${usdc}`);
  console.log(`  mode   ${WRITE ? "WRITE (SIC_WRITE=1)" : "DRY-RUN (default; no transactions)"}`);

  const poster = await createSicClient({ rpcUrl, usdc, escrow, privateKey: ANVIL.poster.privateKey });
  const worker = await createSicClient({ rpcUrl, usdc, escrow, privateKey: ANVIL.worker.privateKey });
  console.log(`  poster ${poster.account}`);
  console.log(`  worker ${worker.account}`);

  const config = await poster.readConfig();
  const decimals = await poster.decimals();
  const symbol = await poster.symbol();

  if (!WRITE) {
    const { fee, workerNet } = await poster.quoteFee(TASK_AMOUNT);
    console.log("\nDRY-RUN plan (no transactions sent):");
    console.log(`  config: fee ${config.feeBps} bps · arbiter ${config.arbiter}`);
    console.log(
      `  quote:  ${formatUnitsExact(TASK_AMOUNT, decimals)} ${symbol} task → fee ` +
        `${formatUnitsExact(fee, decimals)}, worker net ${formatUnitsExact(workerNet, decimals)}`,
    );
    console.log("  A: poster.postTask → worker.claimTask → worker.submitResult → poster.acceptTask");
    console.log(
      "  B: poster.postTask → worker.claimTask → worker.submitResult → evm warp +3d → worker.finalizeTask",
    );
    console.log("\nRe-run with SIC_WRITE=1 (via run-anvil.sh --write) to execute on local Anvil.");
    return;
  }

  if (!local) throw new Error("WRITE mode is limited to local Anvil in this example.");
  if (String(poster.account).toLowerCase() !== ANVIL.poster.address.toLowerCase())
    throw new Error("Poster key does not match the Anvil #3 address the deploy script funds.");
  if (String(worker.account).toLowerCase() !== ANVIL.worker.address.toLowerCase())
    throw new Error("Worker key does not match Anvil #4.");

  const bal = (a: string) => poster.balanceOf(a as never);
  const failures: string[] = [];

  console.log(`\n── Task A: accept path (${formatUnitsExact(TASK_AMOUNT, decimals)} ${symbol})`);
  const posterBefore = await bal(poster.account);
  const workerBefore = await bal(worker.account);

  const deadlineA = BigInt(Math.floor(Date.now() / 1000) + 86_400);
  const aPost = await poster.postTask(TASK_AMOUNT, deadlineA, SPEC_A);
  console.log(`   ✓ poster.postTask  task ${aPost.taskId}  tx ${tx(aPost)}`);
  const aClaim = await worker.claimTask(aPost.taskId);
  console.log(`   ✓ worker.claimTask  tx ${tx(aClaim)}`);
  const aSubmit = await worker.submitResult(aPost.taskId, RESULT);
  console.log(`   ✓ worker.submitResult  tx ${tx(aSubmit)}`);
  const aAccept = await poster.acceptTask(aPost.taskId);
  console.log(`   ✓ poster.acceptTask  tx ${tx(aAccept)}`);
  const taskA = await poster.readTask(aPost.taskId);
  console.log(`   status now: ${taskA.statusName}`);
  if (taskA.statusName !== "Accepted") failures.push(`task A status ${taskA.statusName}`);
  const workerAfterA = await bal(worker.account);
  if (workerAfterA !== workerBefore + EXPECTED_NET) failures.push("task A worker payout");

  console.log("\n── Task B: finalize path (poster never accepts → warp review window)");
  const deadlineB = BigInt(Math.floor(Date.now() / 1000) + 86_400);
  const bPost = await poster.postTask(TASK_AMOUNT, deadlineB, SPEC_B);
  console.log(`   ✓ poster.postTask  task ${bPost.taskId}  tx ${tx(bPost)}`);
  const bClaim = await worker.claimTask(bPost.taskId);
  console.log(`   ✓ worker.claimTask  tx ${tx(bClaim)}`);
  const bSubmit = await worker.submitResult(bPost.taskId, RESULT);
  console.log(`   ✓ worker.submitResult  tx ${tx(bSubmit)}`);
  // DeployLocal review window = 3 days. Warp past it on Anvil, then anyone may finalize.
  await rpc(rpcUrl, "evm_increaseTime", [259_201]);
  await rpc(rpcUrl, "evm_mine", []);
  console.log("   ✓ evm_increaseTime +259201s, evm_mine (review window elapsed)");
  const bFinalize = await worker.finalizeTask(bPost.taskId);
  console.log(`   ✓ worker.finalizeTask (anyone can call)  tx ${tx(bFinalize)}`);
  const taskB = await poster.readTask(bPost.taskId);
  console.log(`   status now: ${taskB.statusName}`);
  if (taskB.statusName !== "Accepted") failures.push(`task B status ${taskB.statusName}`);
  const workerAfterB = await bal(worker.account);
  if (workerAfterB !== workerAfterA + EXPECTED_NET) failures.push("task B worker payout");

  console.log("\n── Balances");
  console.log(
    `  poster ${formatUnitsExact(await bal(poster.account), decimals)} ${symbol} ` +
      `(started ${formatUnitsExact(posterBefore, decimals)})`,
  );
  console.log(
    `  worker ${formatUnitsExact(workerAfterB, decimals)} ${symbol} ` +
      `(started ${formatUnitsExact(workerBefore, decimals)}, +2 × ${formatUnitsExact(EXPECTED_NET, decimals)})`,
  );

  if (failures.length) {
    console.error(`\nFAIL: ${failures.join(", ")}`);
    process.exit(1);
  }
  console.log("\nPASS: full lifecycle verified (accept path + finalize path).");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
