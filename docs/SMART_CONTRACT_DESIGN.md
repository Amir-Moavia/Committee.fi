# Committee.fi — Smart Contract Architecture & Financial Design

**Version:** 1.3 (Final Pre-Implementation Specification)  
**Target Chain:** Avalanche Fuji Testnet (EVM, Solidity `^0.8.24`)  
**Tooling:** Hardhat, OpenZeppelin Contracts v5 (`ERC20`, `SafeERC20`, `ReentrancyGuard`)  

---

## 1. Contract Topology & Approved Policy Decisions

Committee.fi separates factory registry responsibilities from isolated per-circle escrow contracts:

```mermaid
classDiagram
    class CommitteeFactory {
        +address approvedToken
        +address[] allCommittees
        +mapping isCommittee
        +mapping committeesByMember
        +createCommittee(params) address
        +getCommitteesByMember(user) address[]
    }

    class Committee {
        +address token
        +address creator
        +uint256 contributionAmount
        +uint256 collateralAmount
        +uint8 memberCount
        +uint8 activeMemberCount
        +uint8 expelledMembersCount
        +uint8 activeDefaultedCount
        +uint8 currentRoundIndex
        +uint256 resolutionProposalId
        +CommitteeStatus status
        +depositCollateral()
        +cancelCommittee()
        +contribute()
        +settleRound()
        +claimPayout()
        +cureDefault(defaulter, amount)
        +votePartialSettlement(support)
        +confirmCuredRecipientPartialSettlement()
        +rejectCuredRecipientPartialSettlement()
        +dissolveCommittee()
        +withdrawExitBalances()
    }

    class MockUSDC {
        +uint8 decimals = 6
        +faucet()
    }

    CommitteeFactory --> Committee : deploys isolated instances
    Committee --> MockUSDC : SafeERC20 custody (standard approve)
```

### 1.1 Factory & Initialization Validation (`CommitteeFactory.createCommittee` & `Committee` Constructor)

- **`CommitteeFactory.approvedToken`:** `immutable` ERC-20 token address configured once in `CommitteeFactory`'s constructor (`!= address(0)`) for the MVP and passed into every deployed `Committee`.
- **Explicit Creator Forwarding:** `CommitteeFactory.createCommittee(...)` captures `address _creator = msg.sender` and passes `_creator` explicitly into `Committee`'s constructor. `Committee` MUST NOT use `msg.sender` as `creator`, because `CommitteeFactory` is the deploying `msg.sender`.
- **Safe Deadline Arithmetic:** `fundingDuration`, `roundDuration`, and `resolutionDuration` are validated within `[60 seconds, 365 days]`, and Solidity `^0.8.24` checked arithmetic prevents overflow when computing `block.timestamp + duration`.
- **Reentrancy Protection:** `Committee` inherits OpenZeppelin `ReentrancyGuard` (`nonReentrant`) and enforces Checks-Effects-Interactions on **every** external ERC-20 token-transfer pathway (`depositCollateral()`, `contribute()`, `cureDefault()`, `claimPayout()`, and `withdrawExitBalances()`).

`CommitteeFactory.createCommittee(members, payoutOrder, contributionAmount, collateralAmount, fundingDuration, roundDuration, resolutionDuration)` validates all deployment parameters **before** deploying `Committee`, and `Committee`'s constructor defensively re-enforces the core invariants so standalone deployment cannot mis-initialize state:

| Validation Check | Rule / Bound | Factory | `Committee` Constructor | Revert Error |
| :--- | :--- | :---: | :---: | :--- |
| **Approved Token** | `approvedToken != address(0)` (`immutable` in Factory) | Yes (factory init) | Yes (`token != address(0)`) | `InvalidToken()` |
| **Member Count** | `3 <= members.length <= 5` | Yes | Yes | `InvalidMemberCount()` |
| **Nonzero Addresses** | Every `members[i] != address(0)` and `payoutOrder[i] != address(0)` | Yes | Yes | `ZeroAddress()` |
| **No Duplicate Members** | All `members` distinct (`O(N^2)`, `<= 10` checks) | Yes | Yes | `DuplicateMember()` |
| **Creator Is Member** | Explicit `_creator` (`msg.sender` in Factory) exists in `members` | Yes | Yes (`_creator != address(0)` & in `members`) | `CreatorNotMember()` |
| **Payout Permutation** | `payoutOrder.length == members.length`, no duplicates, exact 1-to-1 permutation of `members` | Yes | Yes | `InvalidPayoutOrder()` |
| **Contribution Amount** | `contributionAmount > 0` | Yes | Yes | `InvalidContributionAmount()` |
| **Collateral Bounds** | `contributionAmount <= collateralAmount && collateralAmount <= (N - 1) * contributionAmount` | Yes | Yes | `InvalidCollateralAmount()` |
| **Duration Bounds** | `fundingDuration`, `roundDuration`, `resolutionDuration >= 60 seconds` and `<= 365 days` | Yes | Yes | `InvalidDuration()` |

Upon deployment, `CommitteeFactory` records `isCommittee[committee] = true`, appends to `allCommittees`, and appends to `committeesByMember[m]` for each `m` in `members`.

### Approved MVP & Policy Constraints
1. **Token, Faucet & Approvals:** `MockUSDC` (`6` decimals). Testnet `faucet()` mints exactly **`1,000` whole `mUSDC` tokens (`1_000_000_000` base units)** per call to `msg.sender` with **no per-wallet cooldown or lifetime cap** (testnet-only convenience so evaluators can fund multiple circles). Standard two-step `IERC20.approve` + `SafeERC20.safeTransferFrom` only (no EIP-2612 `permit`).
2. **Onboarding:** Off-chain `committee_drafts` collects and confirms all `3–5` addresses before `CommitteeFactory.createCommittee(...)` deployment (no EIP-712 invite signatures).
3. **Cure Refunds on Dissolution:** Both partial/full self-cure payments and external sponsor cure payments are refunded to their original payers (`refundableBalance[payer]`) if the committee dissolves before the current round settles.
4. **Sponsor Cap:** At most **one distinct external sponsor address** per defaulter per round (`<= 5` sponsor addresses total, preventing unbounded refund loops).
5. **Recipient `NO` Vote:** If a non-defaulting recipient votes `NO` (`support = false`), partial settlement is permanently blocked for that round while the committee stays `PAUSED_DEFAULT` until `resolutionDeadline` so curing remains possible.
6. **Direct ERC-20 Transfers:** Unsolicited direct transfers (`MockUSDC.transfer(committee, X)`) remain permanently unallocated as `untrackedSurplus`, with no administrative sweep function.

---

## 2. Committee Financial Lifecycle & State Transitions

```mermaid
stateDiagram-v2
    [*] --> FUNDING : CommitteeFactory.createCommittee()

    FUNDING --> CANCELLED : Creator cancels OR fundingDeadline expires without full collateral
    FUNDING --> ACTIVE : All N members deposit collateral (Round 0 starts)

    ACTIVE --> ACTIVE : _settleRound() succeeds & remainingPayoutSlots > 0
    ACTIVE --> COMPLETED : _settleRound() succeeds & remainingPayoutSlots == 0
    ACTIVE --> PAUSED_DEFAULT : block.timestamp > roundDeadline & >=1 unpaid member has lockedCollateral < C (Proposal snapshot created)

    PAUSED_DEFAULT --> PAUSED_DEFAULT : Partial cure (shortfall > 0) OR non-decisive vote OR recipient votes NO OR majority reached awaiting recipient YES
    PAUSED_DEFAULT --> ACTIVE : Full cure (shortfall == 0, emits CommitteeResumed; requires settleRound/claimPayout) OR partial settlement passes with >=2 active & remainingPayoutSlots > 0
    PAUSED_DEFAULT --> COMPLETED : Partial settlement passes with >=2 active & remainingPayoutSlots == 0
    PAUSED_DEFAULT --> DISSOLVED : block.timestamp > resolutionDeadline uncured OR partial settlement leaves <2 active members

    CANCELLED --> [*] : withdrawExitBalances()
    COMPLETED --> [*] : claimPayout() / withdrawExitBalances()
    DISSOLVED --> [*] : withdrawExitBalances()
```

### 2.1 Funding Window & Cancellation (`cancelCommittee()`)
- At deployment, `Committee` records `fundingStartedAt = block.timestamp` and `fundingDeadline = block.timestamp + fundingDuration`, entering `FUNDING`.
- **During `FUNDING` before deadline (`block.timestamp <= fundingDeadline`):** Only `creator` (`msg.sender == creator`) may call `cancelCommittee()`. Any other caller reverts with `FundingDeadlineNotExpired()` (or `Unauthorized()` if non-member).
- **After `fundingDeadline` expires (`block.timestamp > fundingDeadline`):** Any committee member (`isMember[msg.sender] == true`, including `creator`) may call `cancelCommittee()` if all `N` collateral deposits have not been completed. Non-members revert with `Unauthorized()`.
- **Transition & Refunds:** `cancelCommittee()` sets `status = CommitteeStatus.CANCELLED` and emits `CommitteeCancelled(msg.sender, block.timestamp)`.
  - Every member who deposited holds `lockedCollateral[m] == collateralAmount` and recovers 100% via `withdrawExitBalances()`.
  - Members who never deposited have `lockedCollateral[m] == 0`, `refundableBalance[m] == 0`, and `claimablePayout[m] == 0`; calling `withdrawExitBalances()` reverts with `NothingToWithdraw()`, guaranteeing non-depositors receive zero refund.

---

## 3. Financial Model, Sub-Ledgers & Conservation Rules

### 3.1 Gross Full-Pot Model (Approved)
- Every active, non-expelled member (`3 <= N <= 5` initially; `activeMemberCount` after expulsions) contributes fixed **`C`** once per active round—**including the round's scheduled recipient**.
- Settled round pot equals **`activeMemberCount × C`** (`N × C` before expulsions).
- Each round has one deadline (`roundDeadline = roundStart + roundDuration`) and fixed predetermined recipient `payoutOrder[roundIndex]`.
- **Indexing:** Solidity uses 0-based `roundIndex` (`0 .. memberCount - 1`); API/UI display `roundNumber = roundIndex + 1`.

### 3.2 Tracked Liability Conservation & Unallocated Sub-Ledgers

All protocol-owned liabilities live in four mutually exclusive accounting buckets:

$$\text{totalTrackedLiability} = \sum_{m} \text{lockedCollateral}[m] + \sum_{r=0}^{N-1} \text{roundPot}[r] + \sum_{a} \text{claimablePayout}[a] + \sum_{a} \text{refundableBalance}[a]$$

**Active Unallocated Round Sub-Ledgers (Zeroed Upon Allocation):**  
While round `r` is unsettled, `roundPot[r]` MUST equal the exact sum of **remaining unallocated** sub-ledger liabilities for round `r`:

$$\text{roundPot}[r] \equiv \sum_{m} \text{unallocatedCash}[r][m] + \sum_{d} \left(\text{unallocatedMemberCure}[r][d] + \text{unallocatedSponsorCure}[r][d] + \text{unallocatedSlashedCollateral}[r][d]\right)$$

- **Zero Double-Allocation Rule:** Whenever `roundPot[r]` is transferred/allocated into `claimablePayout`, `refundableBalance`, or `lockedCollateral`, **every unallocated sub-ledger for round `r` AND `roundPot[r]` itself MUST be reduced to `0` simultaneously**.
- **Historical Telemetry Isolation:** Cumulative reporting counters (such as `historicalContributedTotal[m]` or emitted events) are strictly read-only telemetry and MUST NEVER be added to `totalTrackedLiability`.

**Solvency & Direct ERC-20 Transfer Isolation:**
1. At every block between transactions:
   $$\text{IERC20(token).balanceOf(address(this))} \ge \text{totalTrackedLiability}$$
2. Every contract-mediated transition satisfies $\Delta(\text{balanceOf(this)}) = \Delta(\text{totalTrackedLiability})$.
3. Unsolicited direct `ERC20.transfer` donations bypass all contract buckets and sit permanently unallocated in `untrackedSurplus = balanceOf(this) - totalTrackedLiability` (no sweep function; never blocks settlements or withdrawals).

### 3.3 Exact Ledger Transition Matrix

| Operation | External Token Flow | Source Liability (Decremented / Zeroed) | Destination Liability (Credited) | Net $\Delta(\text{Tracked})$ |
| :--- | :---: | :--- | :--- | :---: |
| `depositCollateral()` | `+K` | External (`msg.sender`) | `lockedCollateral[msg.sender] += K` | `+K` |
| `contribute()` | `+C` | External (`msg.sender`) | `roundPot[r] += C`, `unallocatedCash[r][m] += C` | `+C` |
| `settleRound()` (1:1 cover) | `0` | `lockedCollateral[m] -= C` | `roundPot[r] += C`, `unallocatedSlashedCollateral[r][m] += C` | `0` |
| `settleRound()` (partial cover `< C`) | `0` | `lockedCollateral[m] -= cover` | `roundPot[r] += cover`, `unallocatedSlashedCollateral[r][m] += cover` | `0` |
| `cureDefault(d, amt)` | `+amt` | External (`msg.sender`) | `roundPot[r] += amt`, `unallocatedMemberCure[r][d]` or `unallocatedSponsorCure[r][d] += amt` | `+amt` |
| Normal / Honest Partial Settlement (`pot = roundPot[r]`) | `0` | Zero `roundPot[r]` and all `unallocated*[r][*]` | `lockedCollateral[R] += replenish`, `claimablePayout[R] += (pot - replenish)` | `0` |
| Dissolution OR Recipient-Defaulter Unwind (`pot = roundPot[r]`) | `0` | Zero `roundPot[r]` and all `unallocated*[r][*]` | `refundableBalance[payer] += cash/cures/resolvedCollateral`; `refundableBalance[eligible_i] += equalShareAndDust(forfeitedPool)` | `0` |
| `claimPayout()` | `-out` | `claimablePayout[msg.sender] = 0` | External (`msg.sender`) | `-out` |
| `withdrawExitBalances()` (`COMPLETED`/`DISSOLVED`/`CANCELLED`) | `-out` | Zero `lockedCollateral` *(if non-defaulted/non-expelled)*, `refundableBalance`, `claimablePayout` | External (`msg.sender`) | `-out` |

#### Liability Conservation Scope & Phase 1.6 Transition Matrix

- **A. Implemented & Verified in Phase 1.5 ([Committee.sol](file:///home/amir-moavia/Documents/basecamp/contracts/contracts/Committee.sol)):** `depositCollateral()`, `contribute()`, `_settleMissedContributions()`, `cureDefault()`, `_finalizeRoundPayout()`, `claimPayout()`, and `withdrawExitBalances()` (which already reads and decrements `totalTrackedLiability` for `refundableBalance[msg.sender]`).
- **B. To Be Implemented in Phase 1.6:** Crediting `refundableBalance` (cash, member cures, `sponsorAddress` sponsor cures, resolved collateral, `forfeitedPool` equal+dust shares, and `E == 0` 1:1 fallback) during recipient-defaulter expulsion, external `dissolveCommittee()`, and immediate internal `_dissolveCommittee()`, as well as partial-settlement expulsion.
- **C. To Be Proven After Phase 1.6 Implementation:** Full conservation (`token.balanceOf(this) >= totalTrackedLiability` and exact bucket sum equality) across all Phase 1.6 unwind, sponsor-refund, `E == 0`, and exit-withdrawal paths via Hardhat unit and randomized stateful invariant tests.

| Operation / Path | Transfer? | `lockedCollateral` | `roundPot[r]` | `unallocatedCash` | `unallocatedMemberCure` | `unallocatedSponsorCure` | `unallocatedSlashedCollateral` | `claimablePayout` | `refundableBalance` | $\Delta(\text{totalTrackedLiability})$ |
| :--- | :---: | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **1. Normal Partial Settlement (`!isDefaulted[R]`)** | **No** *(reallocation)* | `+= replenish` (`R`) | `= 0` | `= 0` | `= 0` | `= 0` | `= 0` | `+= (pot - replenish)` (`R`) | Unchanged | **`0`** |
| **2. Recipient-Defaulter Expulsion (`isDefaulted[R]`)** | **No** *(reallocation)* | Unchanged | `= 0` | `= 0` *(to payer)* | `= 0` *(to payer)* | `= 0` *(to `sponsorAddress`)* | `= 0` *(non-defaulted to payer; defaulted to `forfeitedPool` -> `E`)* | Unchanged | `+= cash + mCure + sCure(sponsor) + resolved + forfeitedShares(E)` | **`0`** |
| **3. External `dissolveCommittee()`** | **No** *(reallocation)* | Unchanged *(unlocked on exit if `!isExpelled && !isDefaulted`)* | `= 0` | `= 0` *(to payer)* | `= 0` *(to payer)* | `= 0` *(to `sponsorAddress`)* | `= 0` *(non-defaulted to payer; defaulted to `forfeitedPool` -> `E`, or `1:1` to `d` if `E == 0`)* | Unchanged | `+= cash + mCure + sCure(sponsor) + resolved + (E > 0 ? shares : forfeitable[d])` | **`0`** |
| **4. Immediate Internal `_dissolveCommittee()` (`< 2` active)** | **No** *(reallocation)* | Unchanged *(unlocked on exit if `!isExpelled && !isDefaulted`)* | `= 0` | `= 0` *(to payer)* | `= 0` *(to payer)* | `= 0` *(to `sponsorAddress`)* | `= 0` *(non-defaulted to payer; defaulted to `forfeitedPool` -> `E`, or `1:1` to `d` if `E == 0`)* | Unchanged | `+= cash + mCure + sCure(sponsor) + resolved + (E > 0 ? shares : forfeitable[d])` | **`0`** |
| **5. Exit Withdrawals (`claimPayout` / `withdrawExitBalances`)** | **Yes** (`-out` ERC-20) | `= 0` *(on exit if `!isExpelled && !isDefaulted`)* | Unchanged (`0`) | Unchanged (`0`) | Unchanged (`0`) | Unchanged (`0`) | Unchanged (`0`) | `= 0` *(caller)* | `= 0` *(caller on exit, incl. sponsors)* | **`-out`** |

### 3.4 External vs. Internal Dissolution, Shared Unwind Sequence & Rounding Dust

- **External `dissolveCommittee()` (Permissionless):** Any caller may invoke `dissolveCommittee()` when `status == PAUSED_DEFAULT`, `rounds[r].status == DEFAULT_RESOLUTION`, `block.timestamp > rounds[r].resolutionDeadline`, and `rounds[r].shortfall > 0`. It delegates directly to `_dissolveCommittee(r)`.
- **Internal `_dissolveCommittee(uint8 r)` (Immediate `< 2` Active Guard):** Invoked internally during partial settlement whenever expelling currently unresolved defaulters would leave `activeMemberCount - activeDefaultedCount < 2`. It **does NOT** require `block.timestamp > resolutionDeadline` and executes immediately. It does **NOT** mark members `isExpelled = true` or emit `MemberExpelled` merely to represent dissolution.

When round `r` unwinds (`_dissolveCommittee(r)` or recipient-defaulter expulsion), the contract executes this **exact 10-step ordered sequence** so forfeiture never depends on cleared flags and no tracked liability can be stranded:
1. **Capture Unresolved-Default Status & Forfeitable Collateral (Before Clearing Flags):**
   - For each member `m`, record `wasUnresolvedDefaulter[m] = isDefaulted[m]`.
   - If `isDefaulted[m] == true`, capture `forfeitable[m] = unallocatedSlashedCollateral[r][m]` and accumulate `forfeitedPool += forfeitable[m]`.
2. **Credit Cash, Member-Cure, Sponsor-Cure & Resolved-Collateral Refunds:**
   - For every member `m`: credit `unallocatedCash[r][m]` to `refundableBalance[m]`, `unallocatedMemberCure[r][m]` to `refundableBalance[m]`, and `unallocatedSponsorCure[r][m]` to `refundableBalance[sponsorAddress[r][m]]`.
   - For each member `m` where `!isExpelled[m] && !wasUnresolvedDefaulter[m]` (covered missed payments and fully cured defaults): credit `unallocatedSlashedCollateral[r][m]` `1:1` to `refundableBalance[m]`.
3. **Record Historical Defaults (and Expel Only on Recipient-Defaulter Unwind):**
   - For each member `d` where `wasUnresolvedDefaulter[d] == true`: increment `defaultCount[d] += 1` (exactly once).
   - If **recipient-defaulter expulsion** (`!isDissolution`): set `isExpelled[d] = true`, `expelledMembersCount += 1`, and `activeMemberCount -= 1`.
   - If **dissolution** (`isDissolution`): do **NOT** set `isExpelled[d] = true` and do **NOT** modify `expelledMembersCount` / `activeMemberCount`.
4. **Clear Active Default Flags & Shortfalls:**
   - For each `d` where `wasUnresolvedDefaulter[d] == true`: set `memberShortfallOwed[r][d] = 0` and `isDefaulted[d] = false`.
   - Set `rounds[r].shortfall = 0` and `activeDefaultedCount = 0` (`activeDefaultedCount == count(!isExpelled && isDefaulted) == 0`).
5. **Compute Final Eligible Recipient Set (`E`, Evaluated Across All 3 Priority Tiers):**
   - **Strict Exclusion:** Members with `wasUnresolvedDefaulter[m] == true` or `isExpelled[m] == true` are **NEVER** eligible.
   - **Priority 1:** Non-expelled, non-defaulting members who have **NOT yet received a payout** (`!hasReceivedPayout[m]`) — including on-time payers, covered-missed-payment members, and fully cured members.
   - **Priority 2 (Fallback if Priority 1 is empty):** Non-expelled, non-defaulting members who contributed, covered, or cured in round `r` (`hasContributed[r][m] == true`).
   - **Priority 3 (Final fallback if Priority 2 is empty):** All non-expelled, non-defaulting active members.
6. **Apply `E == 0` Fallback (When Applicable):**
   - If `forfeitedPool > 0` and `E == 0` (all active members were in unresolved default at Step 1), credit each unresolved defaulter's own captured `forfeitable[d]` `1:1` to `refundableBalance[d]` (no cross-subsidy, no double refund).
7. **Distribute `forfeitedPool` & Integer-Division Dust (`E > 0`):**
   - Across `E` eligible members (`1 <= E <= 5`, ordered by fixed `payoutOrder` index):
     `baseShare = forfeitedPool / E`, `dust = forfeitedPool % E`.
     Credit `baseShare` to each eligible member's `refundableBalance`; credit `+ dust` to the **earliest eligible member (`eligible[0]`)**. $(E \times \text{baseShare}) + \text{dust} \equiv \text{forfeitedPool}$ (`0` wei left).
8. **Zero All Source Sub-Ledgers & Round Pot:**
   - Zero all `unallocatedCash[r][*] = 0`, `unallocatedMemberCure[r][*] = 0`, `unallocatedSponsorCure[r][*] = 0`, `unallocatedSlashedCollateral[r][*] = 0`, and `roundPot[r] = 0`.
   - Verify $\Delta(\text{totalTrackedLiability}) == 0$ (`0` stranded liability).
9. **Update Committee & Round Status:**
   - If **dissolution** (`isDissolution`): set `committee.status = DISSOLVED` and `rounds[r].status = DISSOLVED`.
   - If **recipient-defaulter expulsion** (`!isDissolution`): set `rounds[r].status = SKIPPED_EXPELLED` (`payoutExecuted` and `hasReceivedPayout[R]` remain `false`), and advance to the next non-expelled slot (`status = ACTIVE`) or `status = COMPLETED` if `remainingPayoutSlots == 0`.
10. **Emit Exact Events:**
    - If **dissolution**: emit `CommitteeDissolved(r, forfeitedPool, E)` (and **never** `MemberExpelled`).
    - If **recipient-defaulter expulsion**: emit `MemberExpelled(r, d, proposalId)` for each expelled defaulter and `PartialSettlementExecuted(r, proposalId, 0, expelledCount)`.

### 3.5 Numerical Dissolution Example (Example A — 5-Member Circle, $C = 100, K = 150\text{ mUSDC}$)

Setup: `[M1, M2, M3, M4, M5]`, $C = 100$, $K = 150$. Initial deposits: `750` total (`150` each).
- **Round 0 (M1's payout):** M1..M4 pay `100` cash (`400`); M5 misses (`lockedCollateral[M5]: 150 -> 50`, covered). M1 claims `500`.
- **Round 1 (M2's payout):** M2..M4 pay `100` cash (`300`); M1 misses (`lockedCollateral[M1]: 150 -> 50`, covered); M5 misses (`lockedCollateral[M5]: 50 -> 0`, uncovered `50`), Sponsor cures M5's `50`. M2 claims `500`.
  - Post-R1 `lockedCollateral`: `{M1: 50, M2: 150, M3: 150, M4: 150, M5: 0}` (sum `= 500`).
- **Round 2 (M3's payout — Dissolution Round):**
  - M2 and M3 pay `100` cash each (`unallocatedCash[2][M2] = 100`, `unallocatedCash[2][M3] = 100`).
  - Deadline expires; `settleRound()` evaluates unpaid members:
    - **M4 (`150 >= 100`):** Covered missed payment! `lockedCollateral[M4]: 150 -> 50`, `unallocatedSlashedCollateral[2][M4] = 100`, `!isDefaulted[M4]`.
    - **M1 (`50 < 100`):** Uncovered default #1! `cover = 50` (`lockedCollateral[M1]: 50 -> 0`), `unallocatedSlashedCollateral[2][M1] = 50`, `memberShortfallOwed[2][M1] = 50`, `isDefaulted[M1] = true`.
    - **M5 (`0 < 100`):** Uncovered default #2! `cover = 0`, `memberShortfallOwed[2][M5] = 100`, `isDefaulted[M5] = true`.
  - `PAUSED_DEFAULT` begins (`proposalId = 1`): `roundPot[2] = 350`, `rounds[2].shortfall = 150`, `snapshotEligibleVoters = {M2, M3, M4}`, `snapshotEligibleVoterCount = 3`.
  - During `PAUSED_DEFAULT` before `resolutionDeadline`:
    1. **M1** makes a **partial self-cure**: `cureDefault(M1, 20)` $\to$ `unallocatedMemberCure[2][M1] = 20`, `memberShortfallOwed[2][M1] = 30`, `rounds[2].shortfall = 130`, `roundPot[2] = 370` (`M1` stays `isDefaulted == true`).
    2. **External Sponsor `S`** fully cures **M5**: `cureDefault(M5, 100)` $\to$ `sponsorAddress[2][M5] = S`, `unallocatedSponsorCure[2][M5] = 100`, `memberShortfallOwed[2][M5] = 0`, `isDefaulted[M5] = false`, `activeDefaultedCount = 1`, `rounds[2].shortfall = 30`, `roundPot[2] = 470`. *(Proposal denominator remains `3`.)*
- **`dissolveCommittee()` Runs After `resolutionDeadline` Expires (`rounds[2].shortfall = 30 > 0`):**
  1. **Refund Cash & All Cure Payments (Policy Decision #1):**
     - `refundableBalance[M2] += 100` (`unallocatedCash[2][M2] = 0`)
     - `refundableBalance[M3] += 100` (`unallocatedCash[2][M3] = 0`)
     - `refundableBalance[M1] += 20` (`unallocatedMemberCure[2][M1] = 0`)
     - `refundableBalance[S] += 100` (`unallocatedSponsorCure[2][M5] = 0`)
  2. **Return Covered Collateral vs. Designate Forfeited Collateral:**
     - **M4** (`!isDefaulted && !isExpelled`): `unallocatedSlashedCollateral[2][M4] = 100` is **not forfeited** and returns to `refundableBalance[M4] += 100` (`0` left).
     - **M1** (`isDefaulted == true`): `unallocatedSlashedCollateral[2][M1] = 50` enters `forfeitedPool = 50` (`0` left).
  3. **Distribute `forfeitedPool` (`50`) to Eligible Recipients (`!isExpelled && !isDefaulted && !hasReceivedPayout`):**
     - `M1` excluded (`isDefaulted == true` & paid R0); `M2` excluded (`hasReceivedPayout == true`).
     - Eligible set ($E = 3$): `{M3, M4, M5}` (on-time `M3`, covered-missed `M4`, fully-cured `M5`).
     - `baseShare = 50 / 3 = 16`, `dust = 50 % 3 = 2` $\to$ `M3` receives `18`, `M4` receives `16`, `M5` receives `16` (`18 + 16 + 16 = 50`).
     - Zero `roundPot[2] = 0` and all Round 2 unallocated sub-ledgers.
  4. **Final Verification (All Amounts Balance to 0 Wei Residual):**
     - Remaining `lockedCollateral`: `{M1: 0, M2: 150, M3: 150, M4: 50, M5: 0}` (`sum = 350`).
     - `refundableBalance`: `{M1: 20, M2: 100, M3: 118, M4: 116, M5: 16, S: 100}` (`sum = 470`).
     - Total contract balance: `350 + 470 = 820`.
     - Cash-in/out reconciliation: `750 (collat) + 400 (R0) + 300 (R1) + 50 (R1 Sponsor) + 200 (R2) + 20 (M1 cure) + 100 (R2 Sponsor) - 500 (R0 payout) - 500 (R1 payout) = 820`.
     - After every member and Sponsor `S` calls `withdrawExitBalances()`, `totalTrackedLiability == 0`!

---

## 4. Collateral Mechanics, Post-Expulsion Schedules & Auto-Replenishment

### 4.1 Collateral Tiers & 0% Penalty (`1:1`)
- Creator selects `1 × C <= K <= (N - 1) × C` (`FULL` when $K == (N-1)C$, else `PARTIAL`).
- Missed payments covered by collateral or cured via `cureDefault` incur **0% additional penalty** (`1:1`).

### 4.2 Payout Schedule Separation After Expulsion & Derived Schedule Counters

1. **`activeMemberCount` (Stored `uint8`):** Count of non-expelled members (`!isExpelled[m]`). Initialized to `memberCount` (`3..5`), decremented by `1` on each expulsion, and sets the Gross Full-Pot (`activeMemberCount × C`).
2. **`remainingPayoutSlots` (Derived — Never Stored):** Computed dynamically as the count of slots $k \in \{\text{currentRoundIndex}, \dots, \text{memberCount} - 1\}$ where `!isExpelled[payoutOrder[k]] && !rounds[k].payoutExecuted && rounds[k].status != SKIPPED_EXPELLED`. Because `memberCount <= 5`, this is an $O(N \le 5)$ pure derivation with zero risk of stale stored state.
   - **Initial Value:** `memberCount` at Round 1 (`roundIndex = 0`) activation (includes the current slot).
   - **Transition & Completion Detection:** After settling (`SETTLED`) or skipping (`SKIPPED_EXPELLED`) round `r`, scan $k \in \{r+1, \dots, \text{memberCount} - 1\}$; any future slot whose scheduled recipient is expelled (`isExpelled[payoutOrder[k]]`) is marked `SKIPPED_EXPELLED` and skipped. If no non-expelled slot remains (`remainingPayoutSlots == 0`), `committee.status` transitions immediately to `COMPLETED`. A slot is **never** skipped merely because a *different* member was expelled.
3. **`remainingContributionRounds` (Derived — Never Stored):** Computed dynamically inside `_finalizeRoundPayout(r)` as the count of **strictly future** slots $k \in \{r + 1, \dots, \text{memberCount} - 1\}$ where `!isExpelled[payoutOrder[k]]` (already implemented in [Committee.sol](file:///home/amir-moavia/Documents/basecamp/contracts/contracts/Committee.sol#L502-L507)).
   - **Initial Value:** `memberCount - 1` during Round 1 (`roundIndex = 0`, excludes the current slot).
   - **Replenishment Usage:** `futureExposure = remainingContributionRounds * C` caps auto-replenishment (`replenish = min(missingCollateral, futureExposure, grossPot)`), using only eligible non-expelled future contribution rounds. Never derived as `activeMemberCount - 1` or `N - 1 - roundIndex`.

#### Corrected Numerical Schedule Examples (3-, 4-, and 5-Member Committees, $C = 100, K = 100$)
*(Indexing convention: `R1..RN` correspond to 0-based `roundIndex = 0..N-1`, so `payoutOrder = [M1, M2, ...]` maps `R1 -> M1`, `R2 -> M2`, `R3 -> M3`, `R4 -> M4`, `R5 -> M5`.)*

- **3-Member (`payoutOrder = [M1, M2, M3]`):**
  - **R1 (`roundIndex = 0`, Recipient `M1`):** `M1, M2, M3` contribute `100` each (`pot = 300`). Default: none (`recipientDefaulted = false`). Current slot **settled**: `M1` receives `300` (`replenish = 0`). Future slots skipped: none. Next eligible recipient: `M2`. `remainingPayoutSlots` after R1: `2`; `remainingContributionRounds` at R1: `2`.
  - **R2 (`roundIndex = 1`, Recipient `M2`):** `M2, M3` contribute `100` each (`200`). Default: `M1` (**covered** 1:1 by `100` collateral -> `lockedCollateral[M1] = 0`, `defaultCount[M1] = 1`; `recipientDefaulted = false`). Current slot **settled**: `M2` receives `300` (`200` cash + `100` slashed). Future slots skipped: none. Next eligible recipient: `M3`. `remainingPayoutSlots` after R2: `1`; `remainingContributionRounds` at R2: `1`.
  - **R3 (`roundIndex = 2`, Recipient `M3`):** `M2, M3` contribute `100` each (`pot = 200`). Default: `M1` (**uncovered**, `shortfall = 100`; `recipientDefaulted = false`). Voters: `{M2, M3}` vote `YES` (`2 * 2 > 2`, `M3` consented). Expelled: `{M1}` (`activeMemberCount: 3 -> 2`). Current slot **settled**: `M3` receives `200` (`replenish = 0`). Future slots skipped: none. Next eligible recipient: none. `remainingPayoutSlots` after R3: `0`; `remainingContributionRounds` at R3: `0` -> `COMPLETED`. *(If both `M1` and `M2` had defaulted uncovered in R3 leaving `1 < 2` active, `_dissolveCommittee()` executes immediately without `MemberExpelled`.)*

- **4-Member (`payoutOrder = [M1, M2, M3, M4]`) — Defaulting Recipient Expelled on Own Slot:**
  - **R1 (`roundIndex = 0`, Recipient `M1`):** `M1..M4` contribute `100` (`pot = 400`). Default: none. Current slot **settled**: `M1` receives `400`. Next eligible recipient: `M2`. `remainingPayoutSlots` after R1: `3`; `remainingContributionRounds` at R1: `3`.
  - **R2 (`roundIndex = 1`, Recipient `M2`):** `M1, M2, M4` contribute `100` (`300`). Default: `M3` (**covered** 1:1 by `100` collateral -> `lockedCollateral[M3] = 0`, `defaultCount[M3] = 1`; `recipientDefaulted = false`). Current slot **settled**: `M2` receives `400`. Next eligible recipient: `M3`. `remainingPayoutSlots` after R2: `2`; `remainingContributionRounds` at R2: `2`.
  - **R3 (`roundIndex = 2`, Recipient `M3`):** `M1, M2, M4` contribute `100` (`pot = 300`). Default: `M3` (**uncovered**, `shortfall = 100`; **`recipientDefaulted = true`**). Voters: `{M1, M2, M4}` (`M3` excluded) vote `YES` (`3 * 2 > 3`). Expelled: `{M3}` (`activeMemberCount: 4 -> 3`). Current slot **skipped** (`SKIPPED_EXPELLED`, `hasReceivedPayout[M3] = false`): `300` cash refunded (`100` each to `refundableBalance` of `M1, M2, M4`; `forfeitedPool = 0`). Future slots skipped: none. Next eligible recipient: `M4`. `remainingPayoutSlots` after R3: `1`; `remainingContributionRounds` at R3: `1`.
  - **R4 (`roundIndex = 3`, Recipient `M4`):** `M1, M2, M4` contribute `100` (`pot = 300`). Default: none. Current slot **settled**: `M4` receives `300`. Future slots skipped: none. Next eligible recipient: none. `remainingPayoutSlots` after R4: `0`; `remainingContributionRounds` at R4: `0` -> `COMPLETED`.

- **5-Member (`payoutOrder = [M1, M2, M3, M4, M5]`) — Prior Recipient Expelled Without Skipping Other Slots:**
  - **R1 (`roundIndex = 0`, Recipient `M1`):** `M1..M5` contribute `100` (`pot = 500`). Default: none. Current slot **settled**: `M1` receives `500`. Next eligible recipient: `M2`. `remainingPayoutSlots` after R1: `4`; `remainingContributionRounds` at R1: `4`.
  - **R2 (`roundIndex = 1`, Recipient `M2`):** `M2..M5` contribute `100` (`400`). Default: `M1` (**covered** 1:1 by `100` collateral -> `lockedCollateral[M1] = 0`, `defaultCount[M1] = 1`; `recipientDefaulted = false`). Current slot **settled**: `M2` receives `500`. Next eligible recipient: `M3`. `remainingPayoutSlots` after R2: `3`; `remainingContributionRounds` at R2: `3`.
  - **R3 (`roundIndex = 2`, Recipient `M3`):** `M2..M5` contribute `100` (`pot = 400`). Default: `M1` (**uncovered**, `shortfall = 100`; `recipientDefaulted = false`). Voters: `{M2, M3, M4, M5}` (`M3` votes `YES` + `M2, M4` vote `YES`, `3 * 2 > 4`). Expelled: `{M1}` (`activeMemberCount: 5 -> 4`). Current slot **settled**: `M3` receives `400` (`replenish = 0`). Future slots skipped: none (`M1` was R1 recipient, not a future slot). Next eligible recipient: `M4`. `remainingPayoutSlots` after R3: `2` (`R4, R5`); `remainingContributionRounds` at R3: `2` (`R4, R5`).
  - **R4 (`roundIndex = 3`, Recipient `M4`):** `M2..M5` contribute `100` (`pot = 400`). Default: none. Current slot **settled**: `M4` receives `400`. Next eligible recipient: `M5`. `remainingPayoutSlots` after R4: `1`; `remainingContributionRounds` at R4: `1`.
  - **R5 (`roundIndex = 4`, Recipient `M5`):** `M2..M5` contribute `100` (`pot = 400`). Default: none. Current slot **settled**: `M5` receives `400`. Next eligible recipient: none. `remainingPayoutSlots` after R5: `0`; `remainingContributionRounds` at R5: `0` -> `COMPLETED`.

### 4.3 Auto-Replenishment Formula
When settling round `r` for non-expelled, non-defaulting recipient `R = payoutOrder[r]` with `pot = roundPot[r]`:
1. Scan $k \in \{r+1, \dots, N-1\}$ (`<= 4` iterations) counting `!isExpelled[payoutOrder[k]]` $\to$ `remainingContributionRounds`.
2. $\text{futureExposure} = \text{remainingContributionRounds} \times C$
3. $\text{missingCollateral} = (\text{collateralAmount} > \text{lockedCollateral}[R]) ? (\text{collateralAmount} - \text{lockedCollateral}[R]) : 0$
4. $\text{replenish} = \min(\text{missingCollateral},\; \text{futureExposure},\; \text{pot})$
5. $\text{netClaimable} = \text{pot} - \text{replenish}$
6. Zero `roundPot[r]` and all round-`r` sub-ledgers, then credit `lockedCollateral[R] += replenish` and `claimablePayout[R] += netClaimable`.

---

## 5. Multiple Defaults, Curing & Snapshot Voting Specification

### 5.1 Multiple Simultaneous Defaults & Pause Initiation
When `block.timestamp > rounds[r].deadline` and `paidCount < activeMemberCount`, `settleRound()` loops across all `memberCount` slots (`<= 5`):
- **Expelled & Paid Exclusion:** For each `m = payoutOrder[i]`, **skip immediately** if `isExpelled[m] == true` or `hasContributed[r][m] == true`. Expelled members are **never** slashed, **never** counted in `paidCount`, and **never** included in current or future contribution exposure.
- **Covered (`lockedCollateral[m] >= C`):** `lockedCollateral[m] -= C`, `roundPot[r] += C`, `unallocatedSlashedCollateral[r][m] += C`, `hasContributed[r][m] = true`, `paidCount += 1`, `defaultCount[m] += 1`.
- **Uncovered (`lockedCollateral[m] < C`):** `cover = lockedCollateral[m]`, `lockedCollateral[m] = 0`, `roundPot[r] += cover`, `unallocatedSlashedCollateral[r][m] += cover`, `memberShortfallOwed[r][m] = C - cover`, `rounds[r].shortfall += (C - cover)`, `isDefaulted[m] = true`, `activeDefaultedCount += 1`. *(Note: `defaultCount[m]` is NOT incremented yet—it increments exactly once upon full cure, expulsion, or dissolution.)*

If `rounds[r].shortfall == 0`, `_finalizeRoundPayout(r)` executes immediately. Otherwise:
- `committee.status = PAUSED_DEFAULT`, `rounds[r].status = DEFAULT_RESOLUTION`, `rounds[r].resolutionDeadline = block.timestamp + resolutionDuration`.
- **Create Immutable Resolution Proposal Snapshot (`proposalId = ++resolutionProposalId`):**
  - `snapshotEligibleVoter[proposalId][m]` = `isMember[m] && !isExpelled[m] && !isDefaulted[m]`
  - `snapshotEligibleVoterCount[proposalId]` = exact count of `snapshotEligibleVoter == true`
  - `snapshotRecipient[proposalId]` = `payoutOrder[r]`
  - `snapshotRecipientIsEligible[proposalId]` = `!isDefaulted[payoutOrder[r]]`
  - Emit `DefaultResolutionStarted(r, proposalId, rounds[r].shortfall, resolutionDeadline, snapshotEligibleVoterCount[proposalId])`.

### 5.2 Partial & Sponsor-Funded Cures (`cureDefault(address defaulter, uint256 amount)`)
- **Sponsor Eligibility:** Any non-zero address `msg.sender` that is **not** currently in unresolved default (`!isDefaulted[msg.sender]`) — including another committee member or an external non-member — may call `cureDefault(defaulter, amount)`. When `msg.sender != defaulter`, at most `1` distinct external `sponsorAddress[r][defaulter]` is allowed per defaulter per round.
- Requires `nonReentrant`, `status == PAUSED_DEFAULT`, `block.timestamp <= rounds[r].resolutionDeadline`, `isDefaulted[defaulter] == true`, `amount > 0`, `amount <= memberShortfallOwed[r][defaulter]`.
- Tracks `unallocatedMemberCure[r][defaulter]` (`msg.sender == defaulter`) or `unallocatedSponsorCure[r][defaulter]`.
- Updates `roundPot[r] += amount`, `memberShortfallOwed[r][defaulter] -= amount`, `rounds[r].shortfall -= amount`.
- Only when `memberShortfallOwed[r][defaulter] == 0` does `isDefaulted[defaulter] = false`, `activeDefaultedCount -= 1`, `hasContributed[r][defaulter] = true`, `paidCount += 1`, `defaultCount[defaulter] += 1`.
- **Snapshot Preservation:** If one defaulter cures while `rounds[r].shortfall > 0`, `snapshotEligibleVoter` and `snapshotEligibleVoterCount` for the active `proposalId` **DO NOT change**.
- **Resume Condition (No Auto-Finalization):** Committee stays `PAUSED_DEFAULT` until `rounds[r].shortfall == 0` (every individual shortfall is `0`). Upon the final cure that brings `rounds[r].shortfall == 0`:
  - `committee.status` transitions to `ACTIVE` and `rounds[r].status` transitions to `ACTIVE`.
  - Emits `DefaultCured(r, defaulter, msg.sender, amount, 0, 0)` and `CommitteeResumed(r, proposalId)`.
  - **`cureDefault()` does NOT automatically finalize/settle the round.** Someone (the recipient via `claimPayout()` or any participant via `settleRound()`) must invoke `settleRound()` or `claimPayout()` to execute `_finalizeRoundPayout(r)` and advance the round.
  - Even if `partialSettlementBlocked[proposalId] == true` (e.g., recipient previously voted `NO`), once full cure returns the committee to `ACTIVE`, normal full-pot `settleRound()` / `claimPayout()` succeeds normally.

### 5.3 Snapshot Voting Mechanism (`votePartialSettlement(bool support)`)

| Rule | Exact Specification |
| :--- | :--- |
| **Proposal Snapshot** | Bound strictly to active `proposalId` created at `PAUSED_DEFAULT` entry (`snapshotEligibleVoter`, `snapshotEligibleVoterCount`, `snapshotRecipient`, `snapshotRecipientIsEligible`). |
| **Eligible Voters** | Only addresses with `snapshotEligibleVoter[proposalId][msg.sender] == true`. Denominator `snapshotEligibleVoterCount[proposalId]` never changes mid-proposal even if a defaulter later cures partially/fully while another shortfall remains. |
| **Duplicate / Vote Change** | `hasVoted[proposalId][msg.sender]` reverts with `AlreadyVoted()`. Votes are immutable. |
| **Voting & Execution Guards** | Requires `status == PAUSED_DEFAULT`, `rounds[r].status == DEFAULT_RESOLUTION`, `!proposalExecuted[proposalId]`, `!partialSettlementBlocked[proposalId]`, and `block.timestamp <= rounds[r].resolutionDeadline`. `_executePartialSettlement()` and `_executeCuredRecipientPartialSettlement()` set `proposalExecuted[proposalId] = true` first to prevent duplicate partial settlement or proposal re-execution. |
| **Non-Defaulting Recipient (`snapshotRecipientIsEligible == true`)** | **Mandatory Recipient Consent:** Partial settlement executes **if and only if** `recipientVotedYes[proposalId] == true && yesVotes[proposalId] * 2 > snapshotEligibleVoterCount[proposalId]`. If strict majority is reached **before** the recipient votes `YES`, the proposal remains **pending in `PAUSED_DEFAULT`** until either the recipient votes `YES` (executing partial settlement immediately), the recipient votes `NO`, all defaults are cured, or `resolutionDeadline` expires. |
| **Recipient-Only Veto (`support == false`)** | **Recipient-Only Blocking Policy:** Only the non-defaulting scheduled recipient voting `NO` (`support == false`) immediately sets `partialSettlementBlocked[proposalId] = true` and emits `PartialSettlementRejected`. Non-recipient `NO` votes increment `noVotes[proposalId]` for transparency and prevent repeat voting, but do **not** block partial settlement (a general `NO`-majority veto is out of scope for MVP). Once blocked, `votePartialSettlement` reverts with `PartialSettlementIsBlocked()`, while `cureDefault` remains open until `resolutionDeadline`; if fully cured, normal `settleRound()` / `claimPayout()` remains unblocked. |
| **Defaulter Recipient Still Defaulted (`snapshotRecipientIsEligible == false && isDefaulted[R] == true`)** | Recipient is excluded (`Unauthorized()`). Consent is waived; when `yesVotes * 2 > snapshotEligibleVoterCount`, sets `proposalExecuted[proposalId] = true`, expels all currently defaulted members (including `R`), clears their `memberShortfallOwed[r][d]`, reduces `rounds[r].shortfall` to `0`, increments `defaultCount[d] += 1`, decrements `activeDefaultedCount` to `0`, updates `isExpelled` / `activeMemberCount` / `expelledMembersCount`, refunds cash/cures/resolved collateral, distributes `forfeitedPool` equally, marks round `SKIPPED_EXPELLED`, and advances (or dissolves if `< 2` active remain). |
| **Defaulter Recipient Fully Cured Before Partial Settlement (`snapshotRecipientIsEligible == false && isDefaulted[R] == false`)** | **Snapshot Preserved, Slot Protected & Explicit Timeout Rule:** `R` is NOT added to `snapshotEligibleVoter` and `snapshotEligibleVoterCount` is NOT changed. However, because `R` is now cured (`!isDefaulted[R]`), `R` **cannot** be expelled or stripped of their payout slot:<br/>• `R` may call `rejectCuredRecipientPartialSettlement()` **at any time** while `status == PAUSED_DEFAULT`, `rounds[r].status == DEFAULT_RESOLUTION`, `!isDefaulted[R]`, `!proposalExecuted[proposalId]`, `!partialSettlementBlocked[proposalId]`, and `block.timestamp <= resolutionDeadline` (**does NOT require strict majority to be reached first**) to set `partialSettlementBlocked[proposalId] = true` while keeping `cureDefault` open (allowing normal settlement if all shortfalls cure, or permissionless `dissolveCommittee()` after `resolutionDeadline` if shortfalls remain).<br/>• When `yesVotes * 2 > snapshotEligibleVoterCount` is reached, the committee remains `PAUSED_DEFAULT` and emits `CuredRecipientApprovalPending(r, proposalId, R)`. `R` may call `confirmCuredRecipientPartialSettlement()` (requires `msg.sender == R`, `!isDefaulted[R]`, `!proposalExecuted[proposalId]`, majority reached, `!partialSettlementBlocked[proposalId]`, `<= resolutionDeadline`) to set `proposalExecuted[proposalId] = true`, expel **only** remaining `isDefaulted[m] == true` members (or dissolve immediately if `< 2` active remain), clear all `memberShortfallOwed` & `rounds[r].shortfall = 0` & `activeDefaultedCount = 0`, settle Round `r` as a partial-pot payout to `R` (setting `hasReceivedPayout[R] = true`), and advance (or complete if `remainingPayoutSlots == 0`).<br/>• **Timeout Before Confirmation:** If `R` neither confirms nor rejects before `resolutionDeadline`, there is **no implicit consent** and **no automatic expulsion** of `R`; partial settlement cannot execute, and once `block.timestamp > resolutionDeadline` with `rounds[r].shortfall > 0`, permissionless `dissolveCommittee()` becomes available using standard dissolution refund and forfeiture rules. |
| **Expulsion Shortfall Clearing Invariant** | Whenever partial settlement expels unresolved defaulters (whether honest-recipient or cured-recipient path), every expelled defaulter's `memberShortfallOwed[r][d]` is cleared/archived, `rounds[r].shortfall` is reduced to `0`, `defaultCount[d] += 1` once, and `activeDefaultedCount` decrements to `0` **before** the committee resumes `ACTIVE` or advances rounds. A committee never resumes `ACTIVE` with `rounds[r].shortfall > 0`. |
| **`< 2` Active Guard** | If expelling currently unresolved defaulters leaves `activeMemberCount - activeDefaultedCount < 2`, partial settlement cannot continue and executes `_dissolveCommittee()` immediately (even if `block.timestamp <= resolutionDeadline`), **without** emitting `MemberExpelled` or setting `isExpelled = true`, recording `defaultCount` once, clearing active default flags/shortfalls, and emitting `CommitteeDissolved`. |

---

## 6. Default Classification & Counter Mutation Matrix

### 6.1 Counter Mutation Invariants
| Counter | Exact Increment (`+1`) Points | Exact Decrement (`-1` / `0`) Points | Invariant |
| :--- | :--- | :--- | :--- |
| **`defaultCount[m]`** | Increments `+1` **once** per missed obligation: (1) covered slash in `settleRound()`; (2) full cure in `cureDefault()` (`owed == 0`); (3) expulsion of unresolved defaulter; (4) dissolution with unresolved defaulter. | Never decrements. | Monotonic historical count; never double-counts partial cure + expulsion/dissolution. |
| **`activeDefaultedCount`** | Increments `+1` in `settleRound()` when `lockedCollateral[m] < C` sets `isDefaulted[m] = true`. | Decrements `-1` only when `isDefaulted[m]` flips `true -> false`: full cure, expulsion, or dissolution (`= 0`). | Always equals count of `!isExpelled[m] && isDefaulted[m]`; never underflows. |
| **`expelledMembersCount`** | Increments `+1` when `isExpelled[m]` flips `false -> true` during partial settlement. | Never decrements. | Equals `memberCount - activeMemberCount`. |
| **`activeMemberCount`** | Initialized to `memberCount` (`3..5`). | Decrements `-1` when `isExpelled[m]` flips `false -> true`. | Never counts expelled members in pot or exposure. |
| **`paidCount`** | Increments `+1` for `!isExpelled[m] && !hasContributed[r][m]` on: `contribute()`, covered slash in `settleRound()`, or full cure (`owed == 0`). | Reset to `0` on round advance. | Never incremented for expelled members or partial cures (`owed > 0`). |

### 6.2 Default Classification Matrix

| Classification | State & On-Chain Flags | Snapshot Voter Eligible | `defaultCount` | `activeDefaultedMembersCount` | Forfeited on Dissolution? | Eligible for `forfeitedPool`? |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **Covered Missed Payment** | `settleRound()` slashes `C` (`!isDefaulted`, `covered`) | **Yes** | `+1` | `0` | **No** *(returned to `refundableBalance`)* | **Yes** *(if `!hasReceivedPayout` / fallback)* |
| **Fully Cured Uncovered Default** | `cureDefault()` brings `shortfall == 0` (`!isDefaulted`) | Snapshot-frozen *(No if uncured at pause start)* | `+1` | `0` | **No** *(cover & cure returned)* | **Yes** *(if `!hasReceivedPayout` / fallback)* |
| **Unresolved Uncovered Default** | `memberShortfallOwed > 0` (`isDefaulted == true`) | **No** | `+1` at expulsion/dissolution | **+1** | **Yes** *(partial `cover` enters `forfeitedPool`; self-cure refunded)* | **NEVER** |
| **Expelled Member** | `votePartialSettlement` sets `isExpelled = true`, `isDefaulted = false` | **No** *(permanent)* | Preserved | `0` *(counted in `expelledMembersCount`)* | N/A (`0` remaining) | **NEVER** |

---

## 7. Payout, `hasReceivedPayout` & Withdrawal Semantics

- **`hasReceivedPayout[R]` Definition:** `hasReceivedPayout[R]` becomes `true` inside `_finalizeRoundPayout(r)` upon successful settlement of `R`'s scheduled payout slot (`rounds[r].payoutExecuted = true`) — **including a zero-net-payout settlement** where `replenish == pot` and `netClaimable == 0`. It never depends on whether `claimablePayout[R] > 0` or whether an ERC-20 `safeTransfer` has been withdrawn.

| Function | Primary Responsibility | Transfers ERC-20? | Balance Mutations & Guard |
| :--- | :--- | :---: | :--- |
| **`settleRound()`** | Settles accounting or initiates `PAUSED_DEFAULT` | **No** | Requires `status == ACTIVE`, `rounds[r].status == ACTIVE`, `!rounds[r].payoutExecuted` (reverts `RoundAlreadySettled()` / `InvalidRoundStatus()` if `SETTLED`, `SKIPPED_EXPELLED`, or `DISSOLVED`). Allocates `roundPot[r]` into `lockedCollateral[R]` + `claimablePayout[R]`, sets `hasReceivedPayout[R] = true`, `rounds[r].settledMemberCount = activeMemberCount`, `rounds[r].payoutExecuted = true`, and zeroes round-`r` sub-ledgers. |
| **`claimPayout()`** | Auto-settles if ready + transfers `claimablePayout[msg.sender]` | **Yes** *(if `> 0`)* | `nonReentrant`. If `status == ACTIVE && rounds[r].status == ACTIVE && !rounds[r].payoutExecuted && paidCount == activeMemberCount && rounds[r].shortfall == 0`, calls `_finalizeRoundPayout(r)` first. Reads `amount = claimablePayout[msg.sender]`: if `amount > 0`, zeroes `claimablePayout[msg.sender] = 0` **before** `safeTransfer`. If `amount == 0`: if this call just auto-settled Round `r` (`netClaimable == 0`, full pot went to `lockedCollateral[R]`), **succeeds without reverting** and skips `safeTransfer`; if already settled prior with `claimablePayout == 0`, reverts `NothingToWithdraw()`. |
| **`withdrawExitBalances()`** | Terminal exit withdrawal (`COMPLETED`, `DISSOLVED`, `CANCELLED`) for any member or sponsor with positive claimable balance | **Yes** | `nonReentrant`. Computes `(isMember && !isExpelled && !isDefaulted ? lockedCollateral[m] : 0) + refundableBalance[msg.sender] + claimablePayout[msg.sender]`, zeroes all three **before** `safeTransfer`. Reverts `NothingToWithdraw()` on repeat call. |

---

## 8. Canonical Read Views (Financial Health Engine & Indexer Contract Interface)

To guarantee the **Committee Financial Health Engine** and **Indexer Worker** never depend on undocumented getters or MongoDB draft values, `Committee.sol` MUST expose these exact view functions:
1. **`getCommitteeSummary()`:** Returns `(status, contributionAmount, collateralAmount, memberCount, activeMemberCount, currentRoundIndex, fundingStartedAt, fundingDeadline, roundDuration, resolutionDuration, resolutionProposalId, payoutOrder)` — where `payoutOrder` is the immutable `address[]` of length `memberCount`.
2. **`getAllMembersState()`:** Returns parallel arrays of length `memberCount` ordered by `payoutOrder`: `(members, lockedCollateral, claimablePayout, refundableBalance, defaultCount, isDefaulted, isExpelled, hasReceivedPayout, collateralDeposited)`.
3. **`getRoundState(uint8 roundIndex)`:** Returns `(status, recipient, deadline, resolutionDeadline, pot, shortfall, payoutExecuted, settledMemberCount, obligationSatisfiedFlags, memberShortfalls)`:
   - `obligationSatisfiedFlags` (`bool[]`, aligned with `payoutOrder`) is `true` for any active member whose round obligation was satisfied via cash `contribute()`, `1:1` covered collateral slash, or full `cureDefault()`.
   - `settledMemberCount` (`uint8`) is `0` while unsettled, and upon `SETTLED` equals the exact `activeMemberCount` (equivalent to `paidCount`) at the moment round `r` settled.
4. **`getResolutionProposalState(uint256 proposalId)`:** Returns `(roundIndex, eligibleVoterCount, yesVotes, noVotes, recipient, recipientIsEligible, recipientVotedYes, curedRecipientConfirmed, partialSettlementBlocked, proposalExecuted, resolutionDeadline)`.
5. **`getResolutionMemberState(uint256 proposalId, address member)`:** Returns `(isEligibleVoter, hasVoted, votedSupport)`.

*(Security Note: Documentation consistency is a prerequisite for safe engineering, not proof of contract security; formal verification requires implementing and passing the complete Hardhat unit, edge-case, and randomized invariant suites.)*
