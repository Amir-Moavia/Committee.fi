# Committee.fi — Financial Health Engine & Multilingual AI Agent Design

**Version:** 1.1 (Finalized Planning Baseline)  
**Scope:** Deterministic Committee Financial Health Engine (`BigInt`), Payment Irregularity Detection, Reminders, and Configurable Multilingual Gemini Flash Adapter (`en`, `ur`, `roman_ur`)  

---

## 1. Design Philosophy: "Verified On-Chain Integer Math First, Read-Only Multilingual Explanation Second"

Financial applications cannot rely on LLMs to perform token arithmetic, derive solvency ratios, or authorize transactions. Committee.fi enforces a strict **Two-Stage Read-Only Pipeline**:

1. **Deterministic Committee Financial Health Engine (TypeScript + `BigInt`):** Queries **verified on-chain data** directly from Avalanche Fuji RPC (`Committee.sol` views at `asOfBlock`) and uses **precise integer arithmetic** (`BigInt` base units and integer basis points `bps`, where `10000n = 100.00%`; `paymentCompletionBps` is bounded `0..10000` while `collateralCoverageRatioBps` is uncapped `>= 0` and may exceed `10000` when locked collateral exceeds remaining exposure) to compute all six financial health indicators and irregularity signals.
2. **Configurable Gemini Flash Explanation Layer (Read-Only):** Receives *only* the verified JSON output of the Health Engine and explains those exact numbers in **English (`en`)**, **Urdu (`ur`)**, or **Roman Urdu (`roman_ur`)**. **Gemini must never invent, round inconsistently, or modify financial values.**

### Hard Non-Negotiable Constraints
- **Strictly Read-Only:** Neither the Financial Health Engine nor the Gemini adapter possesses private keys, signing capability, blockchain write access, or database write access to financial projections.
- **Configurable Model Selection:** The Gemini Flash model name is configured solely via the `GEMINI_MODEL` environment variable (never hardcoded across application source files).
- **No Overclaiming Collateral:** Both the Health Engine and Gemini prompts explicitly distinguish `PARTIAL` vs `FULL` coverage and never claim partial collateral guarantees all future obligations.

---

## 2. System Pipeline

```mermaid
flowchart LR
    RPC["Verified On-Chain State\n(Committee.sol RPC Views @ asOfBlock)"]
    DB[("MongoDB Metadata\n(Aliases & Historical Event Timestamps)")]
    Health["Deterministic Committee\nFinancial Health Engine\n(Exact BigInt Integer Math)"]
    Cache{"Cached in ai_analyses\nfor (snapshotHash, lang)?"}
    Prompt["Multilingual Context Builder\n(en | ur | roman_ur)"]
    Gemini["Google Gemini API\n(env: GEMINI_MODEL)"]
    Guard["Numeric Grounding &\nNon-Modification Guard"]
    Fallback["Localized Deterministic\nFallback Templates\n(en | ur | roman_ur)"]
    UI["Committee Workspace\nHealth Panel & AI Copilot"]

    RPC --> Health
    DB -.->|"aliases & event times only"| Health
    Health --> Cache
    Cache -->|"HIT"| UI
    Cache -->|"MISS"| Prompt
    Prompt --> Gemini
    Gemini -->|"Valid JSON"| Guard
    Gemini -->|"Error / Timeout"| Fallback
    Guard -->|"Numbers Match Verified Output"| UI
    Guard -->|"Numeric Drift Detected"| Fallback
    Fallback --> UI
```

---

## 3. Deterministic Committee Financial Health Engine Specification

### 3.1 Verified On-Chain Inputs (Fetched Atomically at `asOfBlock`)
For any committee address, the Health Engine pins all RPC calls to a single Fuji block (`{ blockTag: asOfBlock }`) and reads `asOfTimestamp` from `provider.getBlock(asOfBlock)`:
- `getCommitteeSummary()`: `status`, `contributionAmount (C)`, `collateralAmount (K)`, `memberCount (N)`, `activeMemberCount`, `currentRoundIndex`, `fundingStartedAt`, `fundingDeadline`, `roundDuration`, `resolutionDuration`, `resolutionProposalId`, `payoutOrder[]`.
- `getAllMembersState()`: parallel arrays ordered by `payoutOrder`: `members[]`, `lockedCollateral[]`, `claimablePayout[]`, `refundableBalance[]`, `defaultCount[]`, `isDefaulted[]`, `isExpelled[]`, `hasReceivedPayout[]`, `collateralDeposited[]`.
- `getRoundState(0..N-1)`: per round `status`, `recipient`, `deadline`, `resolutionDeadline`, `pot`, `shortfall`, `payoutExecuted`, `settledMemberCount` (`0` while unsettled; `activeMemberCount` / `paidCount` upon `SETTLED`), `obligationSatisfiedFlags[]` (`true` for cash, 1:1 covered slash, or full cure), `memberShortfalls[]`.
- `getResolutionProposalState(proposalId)` & `getResolutionMemberState(proposalId, member)`: exposes proposal eligibility, `eligibleVoterCount`, `yesVotes`, `noVotes`, `recipient`, `recipientIsEligible`, `recipientVotedYes`, `curedRecipientConfirmed`, `partialSettlementBlocked`, `proposalExecuted`, `resolutionDeadline`, and per-member `(isEligibleVoter, hasVoted, votedSupport)`.

**Authoritative Funding Window & Remaining Rounds:**
- `fundingDuration` is derived strictly on-chain as `fundingDeadline - fundingStartedAt` (never read from MongoDB `committee_drafts`).
- `remainingContributionRounds` is computed strictly by scanning future slots `k` in `currentRoundIndex + 1 .. N - 1` where `!isExpelled[payoutOrder[k]]`.
- `remainingMemberObligation` for member `m` is `BigInt(remainingContributionRounds) * C` (plus `C` if current round is active/paused and `!obligationSatisfiedFlags[m]`).
- `hasReceivedPayout[m]` is `true` once member `m`'s scheduled payout slot has settled (`payoutExecuted == true`), including zero-net-payout settlements where `replenish == pot`.

**Historical Lateness Signals & Indexer Lag Reconciliation:**
- MongoDB (`users` / `committee_members` / `onchain_events`) supplies only non-financial member aliases and historical near-deadline payment timestamps (`lateNearDeadlineCount`).
- Before using `lateNearDeadlineCount`, the engine compares `committeeSyncedBlock = min(sync_state.lastProcessedBlock, committee.lastSyncedBlock)` against `asOfBlock`.
- If no indexed record exists or `committeeSyncedBlock < asOfBlock`, the engine sets `historicalSignalsStatus = "STALE_OMITTED"` and `historicalSignalsSyncedBlock = committeeSyncedBlock`, and **omits `CHRONIC_LATE_PAYER`** rather than silently computing incomplete history. *(On-chain `defaultCount > 0` from `getAllMembersState()` is never stale and remains active.)*

### 3.2 Exact Integer Calculations & BigInt Serialization (Zero Floating-Point Math)

All monetary amounts use `BigInt` base units (`MockUSDC`, `6` decimals); percentages and ratios use **integer basis points (`10000n = 100.00%`)** using `BigInt` floor division (`(numerator * 10000n) / denominator`, truncating toward zero), formatted deterministically as strings (e.g., `(bps / 100n).toString(10)` + `.` + `(bps % 100n).toString(10).padStart(2, "0")`).  
**Mandatory Serialization Rule:** Every `BigInt` field MUST be serialized as a **decimal integer string** (`val.toString(10)`) before JSON HTTP responses, SHA-256 `snapshotHash` computation, and MongoDB persistence (`ai_analyses.healthMetrics`). JavaScript `Number` / IEEE-754 floating-point arithmetic is strictly forbidden for financial values.

1. **Payment Completion Percentage (`paymentCompletionBps`, `paymentCompletionFormatted`, bounded `0n..10000n`):**
   - If `status == CANCELLED` or `status == FUNDING`: `0n` (`"0.00%"`).
   - Else if `status == COMPLETED`: `10000n` (`"100.00%"`).
   - Else (`ACTIVE`, `PAUSED_DEFAULT`, or `DISSOLVED`), iterate `r = 0 .. N - 1`:
     - `SKIPPED_EXPELLED`: excluded from both numerator and denominator (`+0n` / `+0n`).
     - `SETTLED`: `completedObligationsCount += BigInt(settledMemberCount)`, `totalScheduledObligationsCount += BigInt(settledMemberCount)` *(handles normal, covered-slash, and post-expulsion partial settlements identically)*.
     - `ACTIVE` or `DEFAULT_RESOLUTION`: `totalScheduledObligationsCount += BigInt(activeMemberCount)`; `completedObligationsCount += count of active non-expelled members with obligationSatisfiedFlags[m] == true` *(excludes partial cures where `memberShortfalls[m] > 0n`)*.
     - `DISSOLVED` *(unsettled round whose cash & cure payments were refunded)*: `completedObligationsCount += 0n`; `totalScheduledObligationsCount += BigInt(activeMemberCount)`.
     - `PENDING`: if `isExpelled[payoutOrder[r]] == true`, excluded (`+0n` / `+0n`); else `totalScheduledObligationsCount += BigInt(activeMemberCount)`.
   - If `totalScheduledObligationsCount == 0n`, return `0n`; else:
     $$\text{paymentCompletionBps} = \frac{\text{completedObligationsCount} \times 10000\text{n}}{\text{totalScheduledObligationsCount}}$$

2. **Outstanding Contribution Exposure (`outstandingContributionExposure`):**
   - Exact `BigInt` base units of unpaid active obligations across the current round and all remaining non-expelled future rounds:
   - If `status` in `{COMPLETED, DISSOLVED, CANCELLED}`: `0n`.
   - If `status == FUNDING`: `BigInt(N) * BigInt(N) * C`.
   - If `status` in `{ACTIVE, PAUSED_DEFAULT}`:
     - Current round unpaid exposure = `(BigInt(activeMemberCount) * C) - currentRoundCollectedPot` *(accounts accurately for partial collateral and partial cures already inside `roundPot[currentRoundIndex]`, ignoring any `untrackedSurplus` from direct ERC-20 donations)*.
     - Future non-expelled rounds exposure = `BigInt(remainingContributionRounds) * BigInt(activeMemberCount) * C` *(where `remainingContributionRounds` counts only future slots `k > currentRoundIndex` whose recipient is `!isExpelled`)*.
     - Total:
       $$\text{outstandingContributionExposure} = \text{currentRoundRemaining} + \text{futureRoundsRemaining}$$

3. **Collateral Coverage Ratio (`collateralCoverageRatioBps`, `collateralCoverageFormatted`, uncapped `>= 0n`):**
   - Let `totalLockedCollateral` = $\sum_{m} \text{lockedCollateral}[m]$ (verified from on-chain `getAllMembersState()`).
   - If `outstandingContributionExposure == 0n` (terminal states): `collateralCoverageRatioBps = 10000n` (`"100.00%"` / `"Fully Settled"`).
   - Otherwise, **uncapped** integer floor division (may exceed `10000n` / `100.00%` in late rounds when locked collateral exceeds remaining exposure, e.g., `30000n` = `"300.00%"`):
     $$\text{collateralCoverageRatioBps} = \frac{\text{totalLockedCollateral} \times 10000\text{n}}{\text{outstandingContributionExposure}}$$
   - Also outputs `initialCoverageTier` (`FULL` when $K == (N-1) \times C$, else `PARTIAL`) and `maxCoverableMissedRoundsPerMember` = `K / C` (integer floor).

4. **Number of Defaulted Members (`defaultedMembersCount`):**
   - `activeDefaultedMembersCount`: exact count of active members with on-chain `isDefaulted == true` (active unresolved default with `memberShortfalls[m] > 0n`).
   - Companion breakdown: `membersWithHistoricalSlashesCount` (`defaultCount > 0`, covering both covered slashes and cured defaults) and `expelledMembersCount` (`isExpelled == true`, excluded from `activeMemberCount` and `outstandingContributionExposure`).

5. **Number of Pending Contributions (`pendingContributionsCount`):**
   - `currentRoundPendingCount`: count of active non-expelled members who have not yet fulfilled the current round (`0` in `FUNDING` or terminal states).
   - `totalRemainingPendingCount`: `currentRoundPendingCount + (remainingContributionRounds * activeMemberCount)` (or `N * N` in `FUNDING`, `0` in terminal states).

6. **Committee Financial Status (`financialStatus`):**
   Deterministic enum derived strictly from verified on-chain status + integer health signals:
   - Terminal states: `COMPLETED`, `DISSOLVED`, `CANCELLED`
   - Paused: `PAUSED_DEFAULT`
   - Funding: `FUNDING_AT_RISK` (if `fundingDuration > 0n` and `(asOfTimestamp - fundingStartedAt) * 2n > fundingDuration` and deposits incomplete) else `FUNDING_IN_PROGRESS`
   - Active:
     - `AT_RISK` if any active member has `lockedCollateral[m] < C` (`ZERO_COLLATERAL_BUFFER`) OR any member has `hasReceivedPayout && defaultCount > 0 && lockedCollateral[m] < remainingMemberObligation` (`POST_PAYOUT_EXPOSURE`)
     - `WATCH` if any `CHRONIC_LATE_PAYER` (when `historicalSignalsStatus == "SYNCED"`) or `DEADLINE_IMMINENT_UNPAID` signal is active
     - `HEALTHY` otherwise.

### 3.3 Deterministic Payment Irregularity Rules
| Signal Code | Severity | Deterministic Condition |
| :--- | :---: | :--- |
| `UNCOVERED_DEFAULT_ACTIVE` | `URGENT` | `status == PAUSED_DEFAULT` and `roundShortfall > 0n` |
| `ZERO_COLLATERAL_BUFFER` | `HIGH` | Any active non-expelled member has `lockedCollateral < C` |
| `POST_PAYOUT_EXPOSURE` | `HIGH` | Member has `hasReceivedPayout == true`, `defaultCount > 0`, and `lockedCollateral < remainingMemberObligation` |
| `CHRONIC_LATE_PAYER` | `MEDIUM` | Member paid within final `15%` (or `< 6h`) of deadline in `>= 2` rounds or had `>= 1` collateral slash |
| `DEADLINE_IMMINENT_UNPAID` | `MEDIUM` | `< 12h` (or `< 20%` of short demo round) left before `roundDeadline` and `currentRoundPendingCount > 0` |
| `FUNDING_STALL` | `LOW` | `FUNDING` past `50%` of funding window with deposits incomplete |
| `PARTIAL_COVERAGE_WARNING` | `INFO` | `K < (N - 1) * C` (`PARTIAL` initial coverage tier) |

---

## 4. Multilingual AI Agent Capabilities (`en`, `ur`, `roman_ur`)

### 4.1 Supported Languages & Framing
- **`en` (English):** Crisp, institutional fintech terminology.
- **`ur` (Urdu Script — اردو):** Natural, clear Urdu financial prose (`RTL` rendering in UI) preserving exact Western digits and `mUSDC` / Fuji contract identifiers so numbers remain unambiguous.
- **`roman_ur` (Roman Urdu):** Everyday Pakistani conversational/fintech clarity (e.g., *"Aap ki committee ka Round 2 active hai; ab tak 300.00 mUSDC jama ho chuke hain aur 100.00 mUSDC baqi hain"*), ideal for users familiar with traditional Pakistani BCs.

### 4.2 Agent Responsibilities
1. **Multilingual Financial Health Explainer (`GET /api/committees/:address/ai/summary?lang=...`):** Translates the Health Engine's 6 verified metrics, detected irregularities, and next actions into the user's selected language.
2. **Contextual Reminder Copy (`ReminderJob`):** Generates deduplicated alerts in `notifications` using the canonical `NotificationType` enum (`COLLATERAL_PENDING`, `ROUND_DUE_SOON`, `ROUND_OVERDUE`, `PAYOUT_READY`, `DEFAULT_PAUSED`, `COLLATERAL_SLASHED`, `EXIT_READY`), always stating that execution requires signing in Core Wallet.
3. **Read-Only Committee Copilot (`POST /api/committees/:address/ai/ask`):** Answers member questions (status, collateral unlock timing, default scenarios, resolution options) in `en`, `ur`, or `roman_ur`, strictly grounded in the `asOfBlock` Health Engine payload.

---

## 5. Grounded Context, Guardrails & Configurable Gemini Setup

### 5.1 Environment-Driven Model Configuration
- Model resolved strictly from `process.env.GEMINI_MODEL` (validated via `zod` at startup, configured to a Gemini Flash model in `.env.example` — **zero hardcoded model strings in application code**).
- Uses official `@google/genai` SDK with `responseMimeType: "application/json"` and strict `responseSchema` for `/ai/summary`.

### 5.2 Anti-Hallucination & Numeric Integrity Guards
1. **Strict System Instruction:** Gemini is explicitly instructed: *"Treat every number, percentage, status, and exposure in `<VERIFIED_HEALTH_METRICS>` as immutable ground truth. Never calculate new totals, never alter any numeric figure, and never imply collateral covers all future obligations unless `initialCoverageTier` is `FULL`."*
2. **Numeric Grounding Post-Check:** Before returning Gemini's output, the backend verifies that key financial status claims match `healthMetrics.financialStatus` and rejects/falls back if Gemini hallucinates unauthorized transaction commands or contradicts numeric metrics.
3. **Prompt-Injection Isolation:** User-supplied strings (`committee.name`, `displayName`, Q&A `question`) are sanitized and isolated inside `<UNTRUSTED_USER_INPUT>` tags.
4. **Multilingual Deterministic Fallbacks:** If Gemini times out (`8s` cap), hits quota limits, or fails grounding checks, the backend automatically emits localized deterministic template summaries in **`en`**, **`ur`**, or **`roman_ur`** populated directly from `healthMetrics` (`generationSource: "FALLBACK_TEMPLATE"`).
5. **UI Provenance Banner:** Every AI panel displays:  
   `Read-Only AI Analysis • Verified On-Chain @ Fuji Block #<asOfBlock> • AI cannot authorize or execute transactions.`

---

## 6. Snapshot Cache Consistency & Rate Limiting

- **Snapshot Hash Definition (`asOfBlock` Excluded):** `snapshotHash` is the SHA-256 hash of the canonicalized Health Engine JSON (all `BigInt` values serialized as decimal strings), **explicitly excluding `asOfBlock` and `asOfTimestamp`**. Consequently, an unchanged on-chain financial state at a later block produces the exact same `snapshotHash`.
- **Live Verification + Block Provenance:** Every `/ai/summary` request **first** executes the live Financial Health Engine at the current `asOfBlock`, then checks `ai_analyses` for `(committeeAddress, snapshotHash, language)` (`24h` TTL).
  - On a **cache HIT**, the API returns the freshly verified `healthMetrics` + `asOfBlock`, along with `aiExplanationMeta: { cacheHit: true, cachedFromBlock: doc.generatedAtBlock, modelUsed, generationSource }`.
  - The UI MUST never claim a cached analysis was verified at a newer block than actually used; when `cacheHit == true`, the provenance banner displays both blocks (e.g., `Verified On-Chain @ Block #<asOfBlock> • AI Explanation Cached from Block #<cachedFromBlock>`).
- **Rate Limits:** `/ai/ask` limited to `10 req/min` and `50 req/day` per authenticated wallet.
