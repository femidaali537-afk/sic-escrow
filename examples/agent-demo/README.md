# examples/agent-demo — two-agent SIC lifecycle (full path)

Runnable example that drives **two distinct keys** (poster + worker) through the whole
SIC task lifecycle against a **local Anvil**, using the repo's mock-USDC deploy flow:

| Task | Steps |
|---|---|
| **A — accept path** | `post → claim → submit → accept` |
| **B — finalize path** | `post → claim → submit → warp review window → finalize` (anyone may call) |

Each step prints its transaction hash and the resulting task status; the run ends with
per-step balance assertions and `PASS`/`FAIL`.

## Requirements

- Foundry (`forge`, `anvil`, `cast`) — https://book.getfoundry.sh
- Node.js 20+ and npm

## One command

```bash
./examples/agent-demo/run-anvil.sh           # DRY-RUN (default): read-only, no transactions
./examples/agent-demo/run-anvil.sh --write   # full lifecycle on local Anvil (SIC_WRITE=1)
```

`run-anvil.sh` starts Anvil, deploys `MockUSDC` + `SICEscrow` via `script/DeployLocal.s.sol`,
installs `sdk/` dependencies if needed, then runs `agent-demo.ts`.

## Environment variables

| Var | Default | Meaning |
|---|---|---|
| `SIC_RPC_URL` | `http://127.0.0.1:18545` | RPC endpoint (set by `run-anvil.sh`) |
| `SIC_WRITE` | *(unset = dry-run)* | `1` = send transactions; anything else = dry-run |
| `SIC_MAINNET` | *(unset)* | must be `true` before the demo will even consider Base mainnet (chain id 8453); local Anvil is the only supported target for `SIC_WRITE=1` in this example |

## Safety (safe by default)

- **Dry-run unless writes are explicitly enabled** — without `SIC_WRITE=1` the script only
  reads config/fee quotes and prints the plan; it sends no transactions.
- **Never prints keys** — only addresses. Placeholder Anvil keys come from
  `sdk/scripts/anvilAccounts.ts` (public Foundry development keys, valueless) and are
  never echoed.
- **Refuses Base mainnet** unless `SIC_MAINNET=true`; refuses any other chain always.
- The finalize path warps time with `evm_increaseTime` on Anvil only — no waiting3 days.

## Example output (write mode, abridged)

```
── Task A: accept path (100.000000 USDC)
   ✓ poster.postTask  task 1  tx 0x…
   ✓ worker.claimTask  tx 0x…
   ✓ worker.submitResult  tx 0x…
   ✓ poster.acceptTask  tx 0x…
   status now: Accepted
── Task B: finalize path (poster never accepts → warp review window)
   …
   ✓ evm_increaseTime +259201s, evm_mine (review window elapsed)
   ✓ worker.finalizeTask (anyone can call)  tx 0x…
   status now: Accepted
PASS: full lifecycle verified (accept path + finalize path).
```

See `docs/AGENT_QUICKSTART.md` for the MCP/CLI flavour of the same lifecycle.
