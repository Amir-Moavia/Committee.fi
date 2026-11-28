# Committee.fi — Development Roadmap, Testing & Deployment Strategy

**Version:** 1.3 (Final Pre-Implementation Specification)  
**Scope:** Implementation Phases, Multi-Process Dependencies, Comprehensive Testing Matrix & Avalanche Fuji Deployment Plan  

---

## 1. Development Phases & Dependencies

The project is organized into six disciplined phases so smart contract invariants are proven first, then consumed cleanly by the independent **Express API**, standalone **Indexer Worker**, **Financial Health Engine**, and **React Frontend**.

```mermaid
flowchart LR
    P0["Phase 0\nRepo & Env Setup"]
    P1["Phase 1\nSolidity Contracts &\nHardhat Test Suite"]
    P2["Phase 2\nFuji Deploy, Verify &\nShared ABI Manifest"]
    P3A["Phase 3A\nExpress API (Auth, Drafts) +\nStandalone Indexer Worker"]
    P3B["Phase 3B\nFrontend Shell, Core Wallet\n& Standard Approve Flows"]
    P4["Phase 4\nFinancial Health Engine (BigInt) &\nMultilingual Gemini AI + Reminders"]
    P5["Phase 5\nFull E2E Fuji Verification,\nAudit & Demo Hardening"]

    P0 --> P1 --> P2
    P2 --> P3A --> P4 --> P5
    P2 --> P3B --> P5
```

### Phase Breakdown

#### Phase 0: Workspace & Environment Scaffolding
- Initialize monorepo layout (`/contracts`, `/backend`, `/frontend`, `/docs`) with TypeScript configs, ESLint/Prettier, `.gitignore`, and `.env.example` templates covering `FUJI_RPC_URL` and `GEMINI_MODEL`.
- Verify Node LTS, Hardhat toolchain, MongoDB connectivity, and Gemini API key.

#### Phase 1: Smart Contracts & Invariant Testing *(Critical Path)*
- Implement `MockUSDC.sol` (`decimals() = 6`, `1,000 mUSDC` `faucet()`, no `permit`).
- Implement `CommitteeFactory.sol` and `Committee.sol` enforcing:
  - Gross Full-Pot Model, `1×C .. (N-1)×C` collateral, `0%` penalty `1:1` slashing.
  - Multi-default `PAUSED_DEFAULT` tracking with immutable `resolutionProposalId` voter snapshots.
  - Partial & single-sponsor `cureDefault(defaulter, amount)` with Policy Decision #1 dissolution refund accounting.
  - `votePartialSettlement(support)` enforcing explicit `recipientVotedYes && yesVotes * 2 > snapshotEligibleVoterCount`.
  - Unallocated sub-ledger zeroing, accurate `remainingContributionRounds` auto-replenishment, covered/cured collateral returns vs. unresolved-defaulter forfeiture, dust-complete distribution, and inert `untrackedSurplus` handling.
- Pass 100% of Hardhat unit, time-travel, edge-case, and randomized invariant tests before Fuji deployment.

#### Phase 2: Fuji Testnet Deployment & Shared ABI Export
- Deploy `MockUSDC` and `CommitteeFactory` to Avalanche Fuji (`43113`) via configurable `FUJI_RPC_URL`.
- Verify source code on Snowtrace/Routescan.
- Export canonical contract addresses and typed ABIs to `/backend/src/config/abi` and `/frontend/src/config/abi`.

#### Phase 3A: Express API + Standalone Indexer Worker *(Parallel with 3B)*
- Set up MongoDB collections and unique indexes (`DATABASE_DESIGN.md`).
- Implement **Process 1 (`apiServer`)**: SIWE nonce/JWT auth, mandatory off-chain `committee_drafts` invite/confirmation flow (no EIP-712), read-only projection endpoints, and `sync_requests` priority hint.
- Implement **Process 2 (`indexerWorker`)**: Standalone Node worker polling Fuji `getLogs`, reconciling contract views, maintaining `sync_state.workerHeartbeatAt`, and prioritizing `sync_requests` where `requestedAt > committees.lastSyncedAt`.

#### Phase 3B: Frontend Fintech Shell & Core Wallet Flows *(Parallel with 3A)*
- Build Tailwind fintech design system (`tabular-nums`, status badges, RTL support for Urdu AI panel).
- Implement EIP-6963 Core Wallet provider, chain `43113` gate, SIWE sign-in, `MockUSDC` Faucet modal, and `TxStepperModal` (standard ERC-20 `approve` -> contract tx).
- Build Landing, Dashboard, Off-Chain Draft & Deploy Wizard (with `PARTIAL` vs `FULL` Collateral Coverage Meter), Invite Confirmation (`/invite/:code`), Committee Workspace, Activity, and Settings pages.

#### Phase 4: Financial Health Engine, Multilingual AI Agent & Reminders
- Build the deterministic **`CommitteeFinancialHealthEngine`** computing all 6 required metrics in `BigInt` from live on-chain RPC state (`asOfBlock`).
- Integrate configurable Gemini Flash adapter (`GEMINI_MODEL` env var) supporting **English (`en`)**, **Urdu (`ur`)**, and **Roman Urdu (`roman_ur`)** with numeric grounding checks, snapshot caching, and localized fallback templates.
- Implement `ReminderJob` inside the Indexer Worker populating deduplicated `notifications` (`COLLATERAL_PENDING`, `ROUND_DUE_SOON`, `ROUND_OVERDUE`, `PAYOUT_READY`, `DEFAULT_PAUSED`, `COLLATERAL_SLASHED`, `EXIT_READY`) and wire the Frontend Health Metrics Panel + Multilingual AI Copilot Drawer.

#### Phase 5: End-to-End Fuji Verification, Security Audit & Demo Polish
- Run complete multi-wallet live testnet scenarios on Fuji using public Fuji RPC + Core Wallet.
- Validate separate-process resilience (restarting `indexerWorker` independently of `apiServer`), verify security checklist, and pre-seed demo circles for evaluation.

---

## 2. Testing Strategy

### 2.1 Smart Contract Testing (Hardhat + Mocha/Chai + Network Helpers)

1. **Lifecycle, Faucet & Funding Cancellation Tests:**
   - 3-, 4-, and 5-member Gross Full-Pot cycles completing all rounds cleanly.
   - `MockUSDC` (`6` decimals) `faucet()` minting exact `1_000_000_000n` (`1,000` whole `mUSDC`) base units + standard `approve` -> `depositCollateral()` / `contribute()`.
   - Auto-activation on `N`-th collateral deposit; `settleRound()` creating `claimablePayout` followed by `claimPayout()`, plus 1-click `claimPayout()` auto-settling a ready round.
   - **Funding Cancellation & Refunds:** Creator cancellation before `fundingDeadline` (`CANCELLED`, non-creator reverts before deadline); any member cancellation after `fundingDeadline` expiry; full `100%` collateral refund via `withdrawExitBalances()`; and revert with `NothingToWithdraw()` for members who never deposited.

2. **Financial Security, Factory Validation & Negative Tests (Must Revert):**
   - **Factory & Initialization Validation:** Reject `approvedToken == address(0)`, `memberCount < 3` or `> 5`, zero addresses, duplicate members, `creator` not in `members`, invalid `payoutOrder` permutations (wrong length, missing member, duplicate slot), `contributionAmount == 0`, out-of-range collateral (`< 1×C` or `> (N-1)×C`), and invalid durations (`< 60s`).
   - Double contribution (`AlreadyContributed()`), double payout/settlement (`RoundAlreadySettled()`), arbitrary collateral withdrawal (`InvalidState()`).
   - Contribution, cure, and vote rejections after deadlines (`evm_increaseTime`).

3. **Multiple Simultaneous Defaults & Partial / Sponsor Cures:**
   - **Mixed Multi-Default Round:** Simulate covered defaulter (`>= C`), partial-collateral defaulter (`0 < cover < C`), and zero-collateral defaulter (`0`) in the same round; verify `memberShortfallOwed`, `rounds[r].shortfall`, and `activeDefaultedCount`.
   - **Partial, Final & Post-Block Full Cures:** Defaulter A pays partial `amount < owed` -> committee stays `PAUSED_DEFAULT`, Defaulter A stays `isDefaulted == true` and cannot vote; Defaulter A completes cure while Defaulter B remains uncured -> stays `PAUSED_DEFAULT`; **full cure of final unresolved default** transitions `PAUSED_DEFAULT -> ACTIVE` (`CommitteeResumed`) without auto-settling until `settleRound()` / `claimPayout()`; **full cure after recipient `NO` blocks partial settlement** (`partialSettlementBlocked == true`) still permits normal `settleRound()` / `claimPayout()`.
   - **Sponsor-Funded Cures & Policy #1 Dissolution Refunds:** External sponsor funds partial or full cure (verifying 1-sponsor-per-defaulter bound); on dissolution before round settlement, prove **both** `unallocatedMemberCure` (even partial self-cures!) and `unallocatedSponsorCure` refund `1:1` to their original payers via `withdrawExitBalances()`.

4. **Snapshot Voting Edge Cases (`votePartialSettlement(bool support)`):**
   - **Immutable Snapshot Denominator:** When Defaulter A cures while Defaulter B remains uncured, verify `snapshotEligibleVoterCount` and `snapshotEligibleVoter` set **do not change**, and Defaulter A (who was defaulted at snapshot creation) cannot vote on that `proposalId`.
   - **Mandatory Recipient Consent & Sequencing:** Prove that when **strict majority is reached before non-defaulting recipient votes `YES`**, the proposal remains pending in `PAUSED_DEFAULT`; and when **recipient votes `YES` after majority has already been reached**, partial settlement executes immediately inside that transaction.
   - **Recipient-Only Veto (`NO` Vote):** Non-defaulting recipient votes `false` -> `partialSettlementBlocked = true` immediately while `cureDefault` remains open until `resolutionDeadline`; non-recipient `NO` votes increment `noVotes` without blocking partial settlement.
   - Duplicate vote / vote-flip revert (`AlreadyVoted()`); post-`resolutionDeadline` vote revert (`DeadlineExpired()`); **execution guards** prevent duplicate partial settlement, proposal re-execution (`proposalExecuted`), or settlement of `SKIPPED_EXPELLED` / `SETTLED` / `DISSOLVED` rounds.
   - **Recipient-is-defaulter case (still defaulted):** Defaulting recipient excluded (`Unauthorized()`); consent waived; strict majority expels defaulter(s), clears `memberShortfallOwed` & `rounds[r].shortfall = 0`, refunds cash/cures/resolved collateral, distributes `forfeitedPool` **equally** (`baseShare` + `dust`), marks round `SKIPPED_EXPELLED`, and skips slot.
   - **Recipient defaults, cures, while another member remains defaulted:** Snapshot denominator and voter set stay immutable (`R` NOT added to `snapshotEligibleVoter`); `rejectCuredRecipientPartialSettlement()` can be called by the cured recipient at any time while `PAUSED_DEFAULT` (without waiting for strict majority) to block partial settlement while keeping `cureDefault` open; when strict majority votes `YES`, committee waits for `R` (`CuredRecipientApprovalPending`), `confirmCuredRecipientPartialSettlement()` expels only remaining unresolved defaulter(s) and pays partial pot to `R` (preserving `R`'s payout slot), and **timeout without confirmation/rejection** triggers no implicit consent or expulsion—allowing permissionless `dissolveCommittee()` after `resolutionDeadline`.
   - **`< 2` active members remaining:** Partial settlement invokes internal `_dissolveCommittee()` immediately (even before `resolutionDeadline`) without emitting `MemberExpelled` or setting `isExpelled`, recording `defaultCount` once, clearing shortfalls/flags, and emitting `CommitteeDissolved`.

5. **Post-Expulsion Schedules, Expelled-Member Exclusion & Zero-Net-Payout `claimPayout()`:**
   - 3-, 4-, and 5-member post-expulsion tests verifying `activeMemberCount`, `remainingPayoutSlots`, and `remainingContributionRounds`.
   - **Expelled member encountered during `settleRound()`:** Expelled member is skipped (`!isExpelled` guard), never slashed, never counted in `paidCount`, and excluded from current/future contribution exposure; loop stays bounded by `memberCount <= 5`.
   - Auto-replenishment capped strictly by `min(missingCollateral, remainingContributionRounds * C, pot)` (never `activeMemberCount - 1`), `0` on final slot, unallocated payout remaining in `claimablePayout`, and zero double-allocation of `roundPot[r]` sub-ledgers.
   - **Zero-net-payout `claimPayout()`:** When `replenish == pot` (`netClaimable == 0`), calling `claimPayout()` auto-settles the round, replenishes `lockedCollateral[R]`, sets `hasReceivedPayout[R] = true`, and **succeeds without reverting** (whereas a second `claimPayout()` after settlement reverts with `NothingToWithdraw()`).

6. **Dissolution Eligibility, Empty-Set Fallback, Counters & Dust:**
   - Verify **covered missed payments** and **fully cured uncovered defaults** receive their round-`r` slashed collateral back into `refundableBalance` and qualify as eligible non-defaulting recipients for `forfeitedPool` (if `!hasReceivedPayout` / fallback).
   - Verify **unresolved uncovered defaulters** (`isDefaulted == true`) and **expelled members** (`isExpelled == true`) NEVER receive `forfeitedPool`, and only unresolved defaulters' `unallocatedSlashedCollateral` enters `forfeitedPool`.
   - **Empty `forfeitedPool` eligibility (`E == 0`):** When all active members are simultaneously in unresolved default at dissolution, `forfeitedPool` returns `1:1` to each unresolved defaulter's `refundableBalance` in exact proportion to their `unallocatedSlashedCollateral[r][d]` (`0` dust, `0` stranded liability), and any caller may invoke permissionless `dissolveCommittee()` after `resolutionDeadline`.
   - **Counter Consistency:** Assert `defaultCount[m]` increments once per missed obligation (never double-counted across partial cure + expulsion/dissolution) and `activeDefaultedCount` matches exact `!isExpelled && isDefaulted` count across curing, expulsion, and dissolution without underflow.
   - Verify prime/odd `forfeitedPool` values (e.g., `50_000_000` or `100_000_001` across `3` eligible members) assign exact `dust` to earliest eligible `payoutOrder` member with `0` residual wei.

7. **Direct Unsolicited ERC-20 Transfers & Repeated Withdrawals:**
   - Unsolicited `MockUSDC.transfer(committee, X)` in every lifecycle phase leaves `untrackedSurplus == X` untouched, does not alter pots/collateral/cures, and never reverts withdrawals.
   - Repeated `claimPayout()` and `withdrawExitBalances()` calls (by members, cured defaulters, or external sponsors) revert with `NothingToWithdraw()` on second attempt.

8. **Randomized Stateful Financial Invariant Testing:**
   - 100+ randomized action-sequence runs across 3–5 member configurations (`1×C .. (N-1)×C`) interleaving all protocol calls + time jumps + unsolicited `MockUSDC.transfer`.
   - Assert after **every** call:
     - `MockUSDC.balanceOf(committee) == totalTrackedLiability + totalDirectDonations`
     - `roundPot[r] == sum(unallocatedCash[r]) + sum(unallocatedMemberCure[r]) + sum(unallocatedSponsorCure[r]) + sum(unallocatedSlashedCollateral[r])`
     - Once settled or dissolved, `roundPot[r] == 0` AND every round-`r` unallocated sub-ledger equals `0`
     - `rounds[r].shortfall == sum(memberShortfallOwed[r])`
     - Terminal full-exit withdrawal leaves `totalTrackedLiability == 0` and `MockUSDC.balanceOf(committee) == totalDirectDonations`.

### 2.2 Financial Health Engine, Backend & Multilingual AI Tests
- **Committee Financial Health Engine Tests (`BigInt`):**
  - Exact basis-point verification across all states (`FUNDING`, `ACTIVE`, `PAUSED_DEFAULT`, `COMPLETED`), **post-expulsion** (`SKIPPED_EXPELLED` excluded, `settledMemberCount` respected), and **post-dissolution** (refunded `DISSOLVED` rounds excluded from completed numerator).
  - **BigInt Serialization & Rounding:** Verify all `BigInt` values serialize as decimal strings in JSON, `snapshotHash`, and MongoDB; verify integer floor division and uncapped `collateralCoverageRatioBps > 10000n` in late `FULL`-coverage rounds.
  - **Indexer Lag & Stale Historical Signals:** Verify `committeeSyncedBlock < asOfBlock` sets `historicalSignalsStatus = "STALE_OMITTED"` and omits `CHRONIC_LATE_PAYER` rather than using incomplete history.
  - **Snapshot Cache Provenance:** Verify `snapshotHash` excludes `asOfBlock`, identical state at a later block hits cache, and response returns both `asOfBlock` and `cachedFromBlock`.
- **API, Draft & Standalone Worker Tests:** SIWE auth, off-chain draft lifecycle, `sync_requests` priority pickup, `$setOnInsert` notification ownership, idempotent `(txHash, logIndex)` worker replay, `reconciler` healing.
- **Multilingual AI & Grounding Guard Tests:** `GEMINI_MODEL` env injection, prompt-injection containment, numeric grounding guard, deterministic template fallbacks in **`en`**, **`ur`**, and **`roman_ur`**.

### 2.3 Frontend & Live Fuji Verification
- Unit tests for 6-decimal `BigInt` formatters, coverage meter, and RTL Urdu rendering; manual multi-wallet Core Wallet E2E checklist on Avalanche Fuji (`43113`).

---

## 3. Deployment Strategy

### 3.1 Environment Topology

| Environment | Blockchain | Runtime Processes | Database |
| :--- | :--- | :--- | :--- |
| **Local Dev** | Hardhat Local Node (`31337`) | Local `apiServer` + Local `indexerWorker` + Vite Dev | Local MongoDB / Docker |
| **Fuji Testnet (Demo)** | Avalanche Fuji (`43113`) via `FUJI_RPC_URL` | **Process 1:** Express `apiServer`<br/>**Process 2:** Standalone `indexerWorker`<br/>**Static Frontend:** Vercel / Netlify | MongoDB Atlas (M0) |

### 3.2 Contract Deployment & ABI Pipeline
1. Fund dedicated **Fuji Deployer Wallet** with testnet `AVAX`.
2. Set `/contracts/.env` (`FUJI_RPC_URL=https://api.avax-test.network/ext/bc/C/rpc`, `DEPLOYER_PRIVATE_KEY`, `SNOWTRACE_API_KEY`).
3. Run `npx hardhat run scripts/deploy.ts --network fuji` to deploy `MockUSDC` (`6` decimals) and `CommitteeFactory`, export `deployments/fuji.json` + ABIs to `/backend` and `/frontend`, and run `npx hardhat verify --network fuji`.

### 3.3 Dual-Process Backend Deployment (`apiServer` + `indexerWorker`)
- Both processes validate shared env config (`zod`): `MONGODB_URI`, `JWT_SECRET`, `FRONTEND_ORIGIN`, `FUJI_RPC_URL`, `FUJI_FALLBACK_RPC_URL`, `FACTORY_ADDRESS`, `MOCK_USDC_ADDRESS`, `DEPLOY_BLOCK`, `GEMINI_API_KEY`, `GEMINI_MODEL`.
- **Process 1 (`npm run start:api`):** Stateless Express server serving HTTP routes, Health Engine RPC reads, and Gemini AI requests.
- **Process 2 (`npm run start:indexer`):** Independent background worker polling from `DEPLOY_BLOCK - 1`, maintaining `sync_state.workerHeartbeatAt` and `notifications`.

### 3.4 Frontend Deployment & Testnet Safety Runbook
- Static Vite build with `VITE_API_BASE_URL`, `VITE_FUJI_RPC_URL`, `VITE_CHAIN_ID=43113`, `VITE_FACTORY_ADDRESS`, `VITE_MOCK_USDC_ADDRESS`.
- Persistent **`AVALANCHE FUJI TESTNET — MOCK ASSETS ONLY`** banner and pre-seeded demo circles prior to evaluation.
