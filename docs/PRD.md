# Committee.fi — Product Requirements Document (PRD)

**Version:** 1.1 (Finalized Planning Baseline)  
**Target Network:** Avalanche Fuji Testnet (Chain ID: `43113`)  
**Status:** Planning Complete — Ready for Review Before Implementation  

---

## 1. Executive Summary & Product Vision

**Committee.fi** is a decentralized rotating savings and credit association (ROSCA) platform inspired by the traditional Pakistani *Committee* (*BC / Bisi*) system. In traditional informal committees, groups of peers contribute a fixed amount on a recurring schedule, and one member receives the pooled pot each round until everyone has received a payout. While culturally ubiquitous and capital-efficient, traditional committees suffer from manual ledger errors, opaque payout tracking, coordinator single-point-of-failure risk, and lack of enforceable collateral when early recipients stop paying.

Committee.fi solves these coordination and transparency challenges by anchoring financial custody, contribution deadlines, collateral locking, payouts, and default resolution in deterministic **Avalanche C-Chain smart contracts**, wrapped in a modern fintech web experience and augmented by a **deterministic Committee Financial Health Engine** paired with a **read-only, multilingual Gemini-powered Committee Intelligence Agent** (English, Urdu, and Roman Urdu).

---

## 2. MVP Scope & Approved Design Decisions

To ensure high security, auditability, and realistic hackathon delivery without overengineering, the MVP adheres strictly to the following locked parameters:

| Dimension | Approved MVP Specification | Out of Scope for MVP |
| :--- | :--- | :--- |
| **Circle Size** | **3 to 5 members** per committee | Dynamic mid-cycle member onboarding; 6+ member circles |
| **Payout Schedule** | **Fixed predetermined payout order** locked prior to deployment | Bidding/auction ROSCA, randomized VRF draw, mid-cycle order swaps |
| **Contribution Model** | **Gross Full-Pot Model:** Every active member (including current recipient) contributes `C`; recipient receives `N × C` *(or `activeMemberCount × C` post-expulsion)* | Net exemption model where recipient skips paying |
| **Asset & Decimals** | Single **Mock ERC-20 testnet token (`MockUSDC` / `mUSDC`)** with **6 decimals** on Avalanche Fuji | Native AVAX pool contributions, multi-token pools, mainnet real assets |
| **Token Approval** | Standard two-step **ERC-20 `approve`** followed by collateral/contribution transaction | EIP-2612 `permit` gasless approvals |
| **Onboarding Flow** | **Off-chain invitation draft** (`committee_drafts`) to collect & confirm all member addresses before deploying the contract | EIP-712 on-chain invitation signatures; direct unconfirmed deployment |
| **Round Cadence** | **One contribution period per round** (`roundDeadline`) | Multi-installment sub-periods, grace-period interest compounding |
| **Collateral & Penalty** | Configurable upfront collateral **`1 × C <= K <= (N - 1) × C`** with explicit `PARTIAL` vs `FULL` tiers; **0% late penalty** (`1:1` coverage) | Yield-bearing DeFi rehypothecation, penalty fees, cross-chain collateral |
| **Indexer & RPC** | **Separate Indexer Worker process** independent of Express API; configurable **`FUJI_RPC_URL`** defaulting to public Fuji RPC | In-process Express indexing; hardcoded RPC URLs |
| **AI Agent & Health Engine** | **Deterministic Financial Health Engine** (`BigInt` on-chain math) + **read-only configurable Gemini Flash model** (`GEMINI_MODEL`) supporting **English, Urdu, and Roman Urdu** | Autonomous transaction signing, wallet custody, hardcoded model names |
| **Environment** | **Testnet assets only** (Avalanche Fuji) | Mainnet deployment, fiat on/off-ramps, KYC/AML integration |

---

## 3. Target Personas

1. **Circle Organizer (Creator):** Initiates an off-chain savings circle draft, configures terms (contribution, collateral tier, round duration, fixed payout order), invites peers to confirm their wallets, deploys the on-chain contract, and participates as a member.
2. **Committee Member:** Confirms participation in an off-chain draft, deposits required collateral after approving `MockUSDC`, makes recurring contributions before each round deadline, receives their scheduled payout, and withdraws remaining exit balances upon completion.
3. **Public / Prospective Viewer (Non-Member):** Inspects landing documentation or invite previews before connecting Core Wallet.

---

## 4. User Roles and Permissions

Committee.fi separates **on-chain financial authority** (enforced by Solidity) from **off-chain coordination authority** (enforced by Express API + SIWE wallet session) and **read-only intelligence** (Health Engine + Gemini agent).

| Capability / Action | Creator | Member | Non-Member | Indexer Worker | AI Agent |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Create off-chain invite draft & invite link | Yes | No | No | No | No |
| Confirm wallet slot on off-chain draft | Yes *(own slot)* | Yes *(own slot)* | No | No | No |
| Deploy on-chain committee (`Factory`) once draft complete | Yes | No | No | No | No |
| Cancel committee before activation (`FUNDING`) | Yes | Yes *(after funding deadline)* | No | No | No |
| Deposit collateral to lock assigned slot | Yes *(if member)* | Yes | No | No | No |
| Contribute round installment (`C`) | Yes *(if member)* | Yes | No | No | No |
| Claim / disburse funded round payout (`claimPayout` / `settleRound`) | Yes *(if recipient / settle)* | Yes *(own round / settle)* | No | No | No |
| Trigger post-deadline round settlement (`settleRound`) | Yes | Yes | Optional *(permissionless liveness)* | No | No |
| Cure an uncovered default (`cureDefault`) | Yes *(on behalf)* | Yes *(defaulter or sponsor)* | Optional *(sponsor)* | No | No |
| Vote on partial-pot settlement (`PAUSED_DEFAULT`) | Yes *(if in proposal snapshot)* | Yes *(if in proposal snapshot)* | No | No | No |
| Trigger dissolution after expired resolution deadline | Yes | Yes *(non-defaulting)* | No | No | No |
| Withdraw unlocked exit balances (`withdrawExitBalances`) | Yes *(if balance > 0)* | Yes *(if balance > 0)* | Optional *(refundable cure > 0)* | No | No |
| Manage own profile, language & reminder preferences | Yes | Yes | No | No | No |
| Index Fuji events & generate notifications | No | No | No | Yes | No |
| Compute verified health metrics & explain state (EN/UR/Roman UR) | No | Yes *(scoped)* | Public demo only | Read-only | **Yes (Read-Only)** |
| **Authorize or execute financial transactions** | **Own wallet only** | **Own wallet only** | **No** | **NEVER** | **NEVER** |

---

## 5. Non-Negotiable Financial Rules & Invariants

Every layer of the application MUST uphold these invariants:

1. **On-Chain Contributions:** Every committee contribution must be transferred and recorded on-chain in the committee smart contract.
2. **Smart-Contract Payouts:** All payouts must be executed exclusively by the committee smart contract to the designated round recipient (or credited to their on-chain `claimablePayout` ledger).
3. **Locked Collateral Custody:** Member collateral must be locked inside the dedicated committee smart contract at onboarding; no admin, creator, backend server, or AI can arbitrarily seize or move funds.
4. **No Arbitrary Collateral Withdrawal:** A member cannot withdraw locked collateral while the committee is `FUNDING`, `ACTIVE`, or `PAUSED_DEFAULT` (only upon `COMPLETED`, `DISSOLVED`, or `CANCELLED`).
5. **Single Contribution Per Round:** A member cannot contribute more than once in the same round (`hasContributed[round][member] == true` reverts on repeat attempt).
6. **Single Payout Per Round:** A round cannot be settled or paid out twice (`payoutExecuted` guard).
7. **Deadline Enforcement:** The smart contract must enforce `roundDeadline` via `block.timestamp`. Normal contributions after deadline are blocked and routed exclusively through default settlement/cure flows.
8. **Explicit 1:1 Collateral & Default Rules:** Missed payments at deadline trigger deterministic `1:1` collateral slashing (`0%` additional penalty) if `lockedCollateral >= contributionAmount`.
9. **Honest Solvency Guarantees (No Overclaiming):** The platform **must never claim** collateral guarantees all future payments unless `collateralAmount == (N - 1) * contributionAmount` (`FULL` coverage). Under `PARTIAL` coverage (`1 × C <= K < (N - 1) × C`), the UI, docs, Health Engine, and AI must explicitly state the exact number of missed rounds each member's collateral can absorb (`floor(K / C)`).
10. **Uncovered Default Pause & Resolution:** Any missed payment that cannot be fully covered by the defaulting member's remaining locked collateral **must pause the current round's payout** (`PAUSED_DEFAULT`) and enter the defined on-chain resolution process (`Cure`, `Partial Settlement`, or `Post-Deadline Dissolution`).
11. **Zero AI Financial Authority:** Neither the Health Engine nor the Gemini AI agent has private keys, signing permissions, or transaction execution pathways.
12. **MongoDB Is Never Financial Truth:** MongoDB stores off-chain metadata, drafts, user profiles, reminders, AI logs, and cached event projections. All balances, Financial Health Engine calculations, and transaction validations rely on verified Avalanche C-Chain state.

---

## 6. Functional Requirements

### FR-1: Wallet Authentication & Network Onboarding
- **FR-1.1:** Users connect via **Core Wallet** (EIP-6963 / EIP-1193 provider detection with graceful EVM fallback notice).
- **FR-1.2:** Frontend validates chain ID `43113` (Avalanche Fuji Testnet) and provides one-click network switch/add prompts.
- **FR-1.3:** Backend authentication uses wallet signature verification (SIWE-style nonce challenge) to establish an authenticated session for off-chain APIs (profile, drafts, AI queries, notifications).

### FR-2: Testnet Token Faucet & Standard ERC-20 Approvals
- **FR-2.1:** Users can mint **`1,000` whole `MockUSDC` (`mUSDC`) tokens (`1_000_000_000` base units, `6` decimals)** directly on Fuji per `faucet()` call (no per-wallet cooldown or lifetime cap on testnet) from an in-app Testnet Faucet modal/drawer.
- **FR-2.2:** Before any financial action, the UI checks `mUSDC` balance, exact ERC-20 `allowance`, and `AVAX` gas balance, guiding users through standard `MockUSDC.approve(committeeAddress, exactAmount)` followed by the target contract call (no EIP-2612 `permit`).

### FR-3: Off-Chain Invitation Draft & On-Chain Committee Deployment
- **FR-3.1:** Creator configures an off-chain **Invitation Draft** (`committee_drafts`):
  - Circle title & description
  - Member count (`3`, `4`, or `5`)
  - Contribution amount per round (`C > 0` in `mUSDC`, 6 decimals)
  - Collateral amount per member (`1 × C <= K <= (N - 1) × C`), displaying a live **Collateral Coverage Meter** distinguishing `PARTIAL` vs. `FULL` coverage
  - Round duration (minimum `60s` on contract; UI presets e.g. `5m` demo up to `30 days`) and Default Resolution window
  - Fixed payout schedule (`slot 1..N`)
- **FR-3.2:** Creator shares the draft invite link (`/invite/:code`). Invited peers connect Core Wallet, authenticate via SIWE, and confirm their wallet address in their assigned slot (creator also confirms their own slot; no EIP-712 invite signatures are used).
- **FR-3.3:** Once all `N` member wallet addresses are collected and confirmed (`READY_TO_DEPLOY`), Creator deploys the immutable `Committee` contract via `CommitteeFactory.createCommittee(...)` and links the deployed contract address to the draft.
- **FR-3.4:** Once deployed (`FUNDING` state), all `N` members must execute `approve` + `depositCollateral()` before `fundingDeadline`. When the `N`-th member deposits collateral, Round 1 activates automatically (`ACTIVE`).
- **FR-3.5:** Creator may cancel during `FUNDING` before `fundingDeadline`, and any member may cancel after `fundingDeadline` passes without all `N` deposits. The committee transitions to `CANCELLED`, deposited members reclaim 100% of their collateral via `withdrawExitBalances()`, and members who never deposited receive zero refund (`NothingToWithdraw()`).

### FR-4: Recurring Round Contributions (Gross Full-Pot Model)
- **FR-4.1:** In an `ACTIVE` round (`1..N`), all active members (including the round's scheduled recipient) execute `approve` + `contribute()` for exact amount `C` prior to `roundDeadline`.
- **FR-4.2:** UI prevents duplicate contribution attempts and the smart contract strictly rejects double contributions in the same round.
- **FR-4.3:** Each contribution emits an on-chain event captured by the standalone Indexer Worker and displayed with a Snowtrace Fuji transaction link.

### FR-5: Round Settlement & Payout Execution
- **FR-5.1:** Once all active members have contributed for the current round, the round's scheduled recipient claims the pot (`N × C`, or `activeMemberCount × C` if a prior defaulter was expelled) via `claimPayout()`, OR any participant triggers `settleRound()` to credit `claimablePayout[recipient]` and advance to the next non-expelled round.
- **FR-5.2:** If a recipient previously had collateral slashed (in an earlier round) and still has remaining non-expelled future contribution rounds (`remainingContributionRounds`), the contract automatically withholds `min(K - lockedCollateral[recipient], remainingContributionRounds * C, roundPot)` from their payout to replenish their collateral pool so remaining rounds stay protected. **`hasReceivedPayout[recipient]` becomes `true` upon successful settlement of the recipient's scheduled payout slot—including a zero-net-payout settlement where the entire pot goes to collateral replenishment—regardless of whether a positive ERC-20 transfer occurs.**
- **FR-5.3:** Upon final active round settlement, the committee transitions to `COMPLETED`, unlocking remaining collateral for withdrawal.

### FR-6: Deadline Enforcement, 1:1 Collateral Slashing & Default Resolution
- **FR-6.1:** Once `block.timestamp > roundDeadline` and one or more active members have not contributed, any participant may invoke `settleRound()`.
- **FR-6.2:** For each unpaid member whose `lockedCollateral >= C`: the contract deducts `C` (`1:1`, `0%` penalty) from their collateral into `roundPot`, increments `defaultCount`, and marks their round obligation covered. If all unpaid members are fully covered, the round settles normally and advances.
- **FR-6.3:** If any unpaid member has `lockedCollateral < C` (an **uncovered shortfall**):
  - Any remaining partial collateral of the defaulter is swept `1:1` into `roundPot`.
  - The round payout is **paused** and the committee transitions to `PAUSED_DEFAULT` with an explicit `resolutionDeadline`.
- **FR-6.4:** Inside `PAUSED_DEFAULT`, three deterministic paths exist:
  1. **Cure Default (`cureDefault(defaulter, amount)`):** The defaulter or an external sponsor deposits full or partial payment (`0%` penalty) toward a defaulter's `memberShortfallOwed` before `resolutionDeadline`. The committee remains `PAUSED_DEFAULT` until every individual shortfall is resolved (`rounds[r].shortfall == 0`), which transitions the committee to `ACTIVE` (`CommitteeResumed`) without auto-settling — someone must call `settleRound()` or `claimPayout()` to finalize the round (succeeding even if `partialSettlementBlocked` was set by a recipient `NO` vote).
  2. **Partial-Pot Settlement & Expulsion (`votePartialSettlement(support)`):**
     - Uses an **immutable resolution proposal snapshot** created when `PAUSED_DEFAULT` begins (`proposalId`, `eligibleVoters`, `eligibleVoterCount`, `recipient`, `recipientIsEligible`). Snapshot denominator never changes if a defaulter later cures partially/fully while other shortfalls remain.
     - *If the scheduled round recipient is non-defaulting:* requires **`recipientVotedYes == true` AND strict majority (`yesVotes * 2 > eligibleVoterCount`)** before `resolutionDeadline` to expel all currently defaulted members, disburse the collected pot to the recipient, and continue remaining non-expelled rounds (or dissolve immediately if `< 2` active members would remain). If strict majority is reached before the recipient votes `YES`, the proposal remains pending in `PAUSED_DEFAULT` until the recipient votes `YES`, votes `NO`, all defaults cure, or `resolutionDeadline` expires. A recipient `NO` vote permanently blocks partial settlement for that round while leaving `cureDefault` open until `resolutionDeadline`.
     - *If the scheduled round recipient is themselves a defaulter:* the recipient has no vote. If still defaulted when strict majority (`yesVotes * 2 > eligibleVoterCount`) passes, the defaulting recipient (and co-defaulters) are expelled, cash/cures/resolved collateral move to `refundableBalance`, forfeited collateral is distributed **equally** across eligible non-defaulting members (`baseShare = forfeitedPool / E`, `dust = forfeitedPool % E` to earliest eligible member), the slot is skipped (`SKIPPED_EXPELLED`), and remaining rounds continue (or dissolve immediately if `< 2` active remain). If the defaulting recipient **fully cures** while another member remains defaulted, the snapshot remains unchanged, the cured recipient is **not** expelled, and may call `rejectCuredRecipientPartialSettlement()` at any time while `PAUSED_DEFAULT` to block partial settlement (keeping `cureDefault` open); once strict majority approves, the cured recipient may call `confirmCuredRecipientPartialSettlement()` to accept the partial pot (expelling only remaining defaulters). If the cured recipient neither confirms nor rejects before `resolutionDeadline`, there is **no implicit consent** and **no automatic expulsion**; partial settlement cannot execute and permissionless `dissolveCommittee()` becomes available after `resolutionDeadline`.
  3. **Dissolution & Escrow Exit:** Once `resolutionDeadline` expires uncured, any caller may invoke permissionless `dissolveCommittee()` (and if `< 2` active members would remain after partial-settlement expulsion, internal `_dissolveCommittee()` executes immediately without marking members expelled). Dissolution refunds cash, partial/full self-cures, external sponsor cures, and covered/cured collateral to their payers, distributes forfeited unresolved-defaulter collateral **equally** across eligible non-defaulting members (`baseShare = forfeitedPool / E`, `dust` to earliest eligible member; or returns `1:1` to each unresolved defaulter's `refundableBalance` if `E == 0`), and unlocks non-defaulting/non-expelled members' `lockedCollateral`.

### FR-7: Exit Balance & Collateral Withdrawal
- **FR-7.1:** When a committee reaches `COMPLETED`, `DISSOLVED`, or `CANCELLED`, any member or external sponsor with a positive exit balance invokes `withdrawExitBalances()` to recover `(non-defaulted & non-expelled ? lockedCollateral : 0) + refundableBalance + claimablePayout`.

### FR-8: Deterministic Financial Health Engine & Multilingual AI Agent
- **FR-8.1:** The **Committee Financial Health Engine** reads verified on-chain state from Avalanche Fuji and uses precise `BigInt` integer arithmetic to compute:
  1. Payment completion percentage (basis points & formatted percentage)
  2. Collateral coverage ratio (basis points & formatted ratio)
  3. Outstanding contribution exposure (`mUSDC` base units & formatted)
  4. Number of defaulted members (uncovered active defaults + historical slash counts)
  5. Number of pending contributions (current round + total remaining scheduled)
  6. Deterministic committee financial status (`HEALTHY`, `WATCH`, `AT_RISK`, `PAUSED_DEFAULT`, `FUNDING_*`, or terminal state)
- **FR-8.2:** A configurable **Gemini Flash** model (`GEMINI_MODEL` env var) explains these verified calculations, highlights deterministic payment irregularities, and answers read-only user questions in **English (`en`)**, **Urdu (`ur`)**, or **Roman Urdu (`roman_ur`)**, never modifying or inventing financial numbers.
- **FR-8.3:** The standalone Indexer Worker generates deduplicated contextual reminders (`notifications`) using the canonical `NotificationType` enum (`COLLATERAL_PENDING`, `ROUND_DUE_SOON`, `ROUND_OVERDUE`, `PAYOUT_READY`, `DEFAULT_PAUSED`, `COLLATERAL_SLASHED`, `EXIT_READY`).

### FR-9: Activity Feed, Notifications & Explorer Verification
- **FR-9.1:** Every financial action displays transaction progress (`Wallet Prompt -> Pending on Fuji -> Confirmed`) and direct links to Snowtrace Fuji Testnet.
- **FR-9.2:** Dashboard and Activity page display notifications and indexed on-chain audit logs with block-number provenance.

---

## 7. Non-Functional Requirements

| Category | Requirement | Target / Implementation |
| :--- | :--- | :--- |
| **Security & Integrity** | Reentrancy protection, Checks-Effects-Interactions, explicit error codes, zero admin backdoors | OpenZeppelin `ReentrancyGuard` + `SafeERC20`; no `ownerWithdrawAll` or arbitrary freeze functions |
| **State Consistency** | Frontend and Health Engine never trust stale DB cache for financial balances | Direct `ethers.js` RPC reads for transaction forms & Health Engine + `lastSyncedBlock` provenance |
| **Process Isolation** | Blockchain indexing runs independently from user-facing API traffic | Separate `indexer-worker` process; Express API never executes continuous RPC polling |
| **Availability & Finality** | Responsive UX aligned with Avalanche Fuji ~2s block finality | `tx.wait(1)` confirmation; configurable `FUJI_RPC_URL` (public Fuji RPC initially) |
| **AI Reliability & Safety** | Zero hallucinated math; multilingual reliability; graceful degradation | Deterministic `BigInt` Health Engine first; configurable Gemini Flash model (`GEMINI_MODEL`); EN/UR/Roman UR template fallbacks |
| **Usability (Fintech UX)** | Institutional fintech UI using `tabular-nums`, explicit risk badges, multi-step tx guidance | Tailwind CSS design system; language selector for AI outputs; explicit testnet disclaimers |
| **Maintainability** | Clean separation between contracts, API, worker, Health Engine, AI adapter, and React UI | Modular TypeScript services, shared ABI manifests, isolated contract-per-committee pattern |

---

## 8. Success Criteria (Hackathon MVP)

1. End-to-end live demo on **Avalanche Fuji Testnet** using **Core Wallet** and **`MockUSDC` (`6` decimals)**: Off-chain draft invite & confirm -> Deploy circle -> Lock collateral -> Run Gross Full-Pot contributions & payouts -> Demonstrate both **1:1 Collateral-Covered Default** and **Uncovered Default (`PAUSED_DEFAULT` + Resolution)** -> Complete & withdraw exit balances.
2. **100% Automated Invariant Verification** across Hardhat contract tests (double-pay rejection, double-payout rejection, arbitrary collateral withdrawal rejection, recipient-defaulter partial settlement, exact token conservation across all exit paths) and `BigInt` Health Engine tests.
3. **Multilingual Committee Intelligence Agent** accurately explains Financial Health Engine metrics in **English**, **Urdu**, and **Roman Urdu** without altering figures or holding signing authority.
