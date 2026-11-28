# Committee.fi — MongoDB Database Design

**Version:** 1.1  
**Role of MongoDB:** Off-Chain Coordination, Event Projections, Notifications & Multilingual AI Audit Persistence  

---

## 1. Core Data Modeling Principles

1. **MongoDB Is Never the Source of Truth for Financial State:**  
   All authoritative balances (`lockedCollateral`, `roundPot`, `claimablePayout`, `refundableBalance`), round deadlines, and default statuses live exclusively on **Avalanche Fuji C-Chain** inside each `Committee.sol` contract. Both the Frontend pre-flight checks and the **Committee Financial Health Engine** query verified on-chain views directly.
2. **Single-Writer Ownership for Indexed Projections:**  
   Only the standalone **Indexer Worker Process** writes to `sync_state`, `onchain_events`, `committees` (reading `description` from linked `committee_drafts`), `committee_members`, and `rounds`.  
   - **Priority Sync Requests (`sync_requests`):** Express API is the **sole writer** to `sync_requests` (`POST /api/committees/:address/sync-request`). The Indexer Worker only **reads** `sync_requests.requestedAt > committees.lastSyncedAt` to prioritize reconciliation — two processes never write to `committees`.
   - **Notifications Field-Level Ownership (`notifications`):** Indexer Worker is the **sole creator** of `notifications`, upserting by `dedupeKey` using `$setOnInsert: { read: false }` (never overwriting `read` on existing documents). Express API is the **sole updater** of `{ read: true, readAt }` scoped to `{ _id, recipientAddress }`.
   - Express API owns all off-chain collections: `users`, `auth_nonces`, `committee_drafts`, `sync_requests`, `ai_analyses`, and `ai_qa_logs`.
3. **BigInt-Safe Token Storage (`6` Decimals):**  
   All `MockUSDC` (`mUSDC`) quantities (`6` decimals) are stored as **decimal integer strings** in base units (e.g., `"100000000"` for `100.000000 mUSDC`) to eliminate IEEE-754 floating-point precision loss.
4. **Canonical Lowercase Addresses:**  
   All EVM addresses (`0x...`) are validated and normalized to **lowercase** on write (`/^0x[a-f0-9]{40}$/`) across every collection and index.
5. **Idempotent Event Ingestion:**  
   Every indexed blockchain event is keyed by a unique compound index on `(txHash, logIndex)`.

---

## 2. Entity-Relationship Overview

```mermaid
erDiagram
    USERS ||--o{ AUTH_NONCES : "signs login challenge"
    USERS ||--o{ COMMITTEE_DRAFTS : "creates / confirms slot"
    USERS ||--o{ NOTIFICATIONS : "receives reminders"
    COMMITTEE_DRAFTS ||--o| COMMITTEES : "deploys to"
    COMMITTEES ||--|{ COMMITTEE_MEMBERS : "tracks projection of"
    COMMITTEES ||--|{ ROUNDS : "tracks round state"
    COMMITTEES ||--o{ ONCHAIN_EVENTS : "emits logs"
    COMMITTEES ||--o{ AI_ANALYSES : "cached multilingual report"
    COMMITTEES ||--o{ AI_QA_LOGS : "copilot history"
    SYNC_STATE ||--o{ ONCHAIN_EVENTS : "tracks worker cursor"
```

---

## 3. Collection Specifications

### 3.1 `users` *(Owned by Express API)*
Stores off-chain wallet identities, preferred AI language, and notification preferences.

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `walletAddress` | `string` | Yes | Lowercase EVM address (`0x...`) |
| `displayName` | `string` | No | User-chosen alias (max 40 chars, sanitized) |
| `preferredLanguage` | `string` | Yes | `"en" \| "ur" \| "roman_ur"` (default `"en"`) |
| `notificationPrefs` | `object` | Yes | `{ deadlineHoursBefore: [24, 6], inAppEnabled: true }` |
| `createdAt` | `Date` | Yes | Account creation timestamp |
| `updatedAt` | `Date` | Yes | Last update timestamp |

**Indexes:**
- `{ walletAddress: 1 }` — **Unique**

---

### 3.2 `auth_nonces` *(Owned by Express API)*
Short-lived single-use SIWE challenges for wallet authentication.

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `walletAddress` | `string` | Yes | Lowercase EVM address |
| `nonce` | `string` | Yes | Cryptographically random 32-byte hex string |
| `expiresAt` | `Date` | Yes | TTL expiration (`now + 5 minutes`) |
| `used` | `boolean` | Yes | Prevents replay attacks |

**Indexes:**
- `{ walletAddress: 1, nonce: 1 }` — Unique lookup
- `{ expiresAt: 1 }` — **TTL index** (`expireAfterSeconds: 0`)

---

### 3.3 `committee_drafts` *(Owned by Express API)*
Mandatory pre-deployment off-chain coordination collection used to collect and confirm all `3–5` member wallet addresses and fixed payout order before calling `CommitteeFactory.createCommittee(...)` (no EIP-712 invite signatures).

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `inviteCode` | `string` | Yes | Short URL-safe token (e.g., `bc-8f3k2m`) |
| `creatorAddress` | `string` | Yes | Lowercase creator wallet address |
| `title` | `string` | Yes | Circle name (max 64 chars) |
| `description` | `string` | No | Off-chain notes/purpose (max 280 chars) |
| `tokenAddress` | `string` | Yes | `MockUSDC` Fuji contract address |
| `tokenDecimals` | `number` | Yes | `6` |
| `contributionAmount` | `string` | Yes | Base-unit string (e.g., `"100000000"`) |
| `collateralAmount` | `string` | Yes | Base-unit string (`1x.. (N-1)x contributionAmount`) |
| `collateralCoverageTier` | `string` | Yes | `"FULL" \| "PARTIAL"` |
| `memberCount` | `number` | Yes | `3`, `4`, or `5` |
| `fundingDurationSec` | `number` | Yes | Collateral deposit window in seconds after deployment |
| `roundDurationSec` | `number` | Yes | Round length in seconds |
| `resolutionDurationSec` | `number` | Yes | Default cure window in seconds |
| `slots` | `array` | Yes | `[{ slotIndex: 0, invitedEmailOrLabel?: string, walletAddress: string \| null, confirmed: boolean, confirmedAt: Date \| null }]` |
| `status` | `string` | Yes | `OPEN \| READY_TO_DEPLOY \| DEPLOYED \| EXPIRED` |
| `deployedCommitteeAddress` | `string` | No | Populated once factory tx confirms |
| `createdAt` | `Date` | Yes | Creation timestamp |
| `expiresAt` | `Date` | Yes | Draft expiration (`now + 7 days`) |

**Indexes:**
- `{ inviteCode: 1 }` — **Unique**
- `{ creatorAddress: 1, status: 1 }`
- `{ "slots.walletAddress": 1 }`

---

### 3.4 `committees` *(Indexed Projection — Worker-Only Writer)*
Cached representation of each deployed `Committee.sol` instance on Avalanche Fuji. All fields are written exclusively by the standalone Indexer Worker (Express API has read-only access).

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `contractAddress` | `string` | Yes | Lowercase deployed `Committee.sol` address |
| `factoryAddress` | `string` | Yes | `CommitteeFactory.sol` address |
| `chainId` | `number` | Yes | `43113` (Avalanche Fuji) |
| `deployTxHash` | `string` | Yes | Creation transaction hash |
| `deployedBlock` | `number` | Yes | Creation block number |
| `name` | `string` | Yes | Circle title |
| `description` | `string` | No | Off-chain description linked from draft |
| `creatorAddress` | `string` | Yes | Lowercase creator wallet |
| `tokenAddress` | `string` | Yes | `MockUSDC` contract address |
| `tokenSymbol` | `string` | Yes | `"mUSDC"` |
| `tokenDecimals` | `number` | Yes | `6` |
| `contributionAmount` | `string` | Yes | Base units string |
| `collateralAmount` | `string` | Yes | Base units string |
| `collateralCoverageTier` | `string` | Yes | `"FULL" \| "PARTIAL"` |
| `memberCount` | `number` | Yes | `3..5` |
| `activeMemberCount` | `number` | Yes | Starts at `memberCount`, decrements on expulsion |
| `roundDurationSec` | `number` | Yes | Round duration |
| `resolutionDurationSec` | `number` | Yes | Cure window duration |
| `fundingStartedAt` | `Date` | Yes | On-chain `fundingStartedAt` timestamp |
| `fundingDeadline` | `Date` | Yes | Cutoff for initial collateral deposits |
| `status` | `string` | Yes | `FUNDING \| ACTIVE \| PAUSED_DEFAULT \| COMPLETED \| DISSOLVED \| CANCELLED` |
| `currentRoundNumber` | `number` | Yes | `0` during `FUNDING`, `1..N` when active/finished |
| `totalRounds` | `number` | Yes | Equal to `memberCount` |
| `payoutOrder` | `string[]` | Yes | Ordered array of lowercase member addresses |
| `lastSyncedBlock` | `number` | Yes | Highest Fuji block reconciled by Worker |
| `lastSyncedAt` | `Date` | Yes | Timestamp of last Worker reconciliation |

**Indexes:**
- `{ contractAddress: 1 }` — **Unique**
- `{ creatorAddress: 1, status: 1 }`
- `{ payoutOrder: 1, status: 1 }`
- `{ status: 1, currentRoundNumber: 1 }`

---

### 3.5 `committee_members` *(Indexed Projection — Worker Written)*
Per-member projection within each committee.

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `committeeAddress` | `string` | Yes | Lowercase `Committee.sol` address |
| `walletAddress` | `string` | Yes | Lowercase member address |
| `payoutSlot` | `number` | Yes | `1`-indexed payout round assignment (`1..N`) |
| `collateralDeposited` | `boolean` | Yes | Whether initial collateral has been locked |
| `lockedCollateral` | `string` | Yes | Current projected locked collateral (base units) |
| `claimablePayout` | `string` | Yes | Unwithdrawn settled payout balance (base units) |
| `refundableBalance` | `string` | Yes | Dissolution/cancellation refund balance (base units) |
| `defaultCount` | `number` | Yes | Total collateral-slashed or cured defaults |
| `isDefaulted` | `boolean` | Yes | True if currently in uncovered default |
| `isExpelled` | `boolean` | Yes | True if expelled via partial settlement |
| `hasReceivedPayout` | `boolean` | Yes | True once payout round settled/credited |
| `onTimePaymentCount` | `number` | Yes | Computed from indexed contribution vs deadline timestamps |
| `lateNearDeadlineCount` | `number` | Yes | Payments within final 15% (or 6h) of round window |
| `lastSyncedBlock` | `number` | Yes | Block provenance |

**Indexes:**
- `{ committeeAddress: 1, walletAddress: 1 }` — **Unique**
- `{ walletAddress: 1, committeeAddress: 1 }`
- `{ committeeAddress: 1, payoutSlot: 1 }`

---

### 3.6 `rounds` *(Indexed Projection — Worker Written)*
Per-round progress, contribution tracking, and default resolution state.

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `committeeAddress` | `string` | Yes | Lowercase `Committee.sol` address |
| `roundNumber` | `number` | Yes | `1`-indexed (`roundIndex + 1`) |
| `roundIndex` | `number` | Yes | `0`-indexed Solidity index (`0..N-1`) |
| `recipientAddress` | `string` | Yes | Lowercase scheduled recipient |
| `status` | `string` | Yes | `PENDING \| ACTIVE \| DEFAULT_RESOLUTION \| SETTLED \| SKIPPED_EXPELLED \| DISSOLVED` |
| `startedAt` | `Date` | No | Round activation timestamp |
| `deadline` | `Date` | No | On-chain `roundDeadline` |
| `resolutionDeadline` | `Date` | No | Populated when `DEFAULT_RESOLUTION` begins |
| `expectedPot` | `string` | Yes | Active target pot in base units |
| `collectedPot` | `string` | Yes | Total collected/covered so far in base units |
| `shortfallAmount` | `string` | Yes | Aggregate uncovered shortfall (`"0"` unless paused; sum of `shortfallsByMember`) |
| `shortfallsByMember` | `object` | Yes | Map `{ [walletAddress]: string }` tracking individual `memberShortfallOwed` |
| `resolutionProposalId` | `number` | No | Active/last snapshot proposal ID for `PAUSED_DEFAULT` voting |
| `snapshotEligibleVoters` | `string[]` | Yes | Immutable snapshot of eligible voter addresses for `resolutionProposalId` |
| `snapshotRecipient` | `string` | No | Immutable scheduled recipient address at proposal creation |
| `snapshotRecipientIsEligible` | `boolean` | No | Whether `snapshotRecipient` was non-defaulting at proposal creation |
| `sponsorsByDefaulter` | `object` | Yes | Map `{ [defaulterAddress]: { sponsorAddress, amount } }` (`<= 1` sponsor per defaulter) |
| `payoutExecuted` | `boolean` | Yes | True once settled/credited or claimed |
| `payoutAmount` | `string` | No | Gross pot before auto-replenish retention |
| `payoutTxHash` | `string` | No | Tx hash of payout claim or settlement |
| `contributions` | `array` | Yes | `[{ memberAddress, status: "PENDING"\|"PAID"\|"COVERED_BY_COLLATERAL"\|"CURED"\|"DEFAULTED", amount, paidAt, txHash }]` |
| `partialSettlementVotes` | `array` | Yes | `[{ voterAddress, support: boolean, votedAt: Date }]` (immutable per round) |
| `partialSettlementBlocked` | `boolean` | Yes | True if the non-defaulting (or cured) scheduled recipient vetoed partial settlement (`NO` / reject) |
| `lastSyncedBlock` | `number` | Yes | Block provenance |

**Indexes:**
- `{ committeeAddress: 1, roundNumber: 1 }` — **Unique**
- `{ status: 1, deadline: 1 }`

---

### 3.7 `onchain_events` *(Immutable Audit Log — Worker Written)*
Append-only log of verified Avalanche Fuji events emitted by `CommitteeFactory` and `Committee` contracts.

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `committeeAddress` | `string` | Yes | Lowercase `Committee.sol` address (or factory for creation) |
| `eventName` | `string` | Yes | Event identifier |
| `actorAddress` | `string` | No | Primary wallet involved |
| `roundNumber` | `number` | No | `1`-indexed round if applicable |
| `amount` | `string` | No | Base-unit amount string if applicable |
| `args` | `object` | Yes | Decoded raw ABI event arguments |
| `txHash` | `string` | Yes | Lowercase 66-char transaction hash |
| `blockNumber` | `number` | Yes | Block number on Fuji |
| `logIndex` | `number` | Yes | Log index within transaction |
| `blockTimestamp` | `Date` | Yes | Block timestamp |
| `createdAt` | `Date` | Yes | Ingestion timestamp |

**Indexes:**
- `{ txHash: 1, logIndex: 1 }` — **Unique**
- `{ committeeAddress: 1, blockNumber: -1, logIndex: -1 }`
- `{ actorAddress: 1, blockNumber: -1 }`

---

### 3.8 `notifications` *(Strict Field-Level Ownership: Worker Creates, API Marks Read)*
Contextual reminders and operational alerts surfaced in the UI.
- **Concurrency & Ownership Rule:** Indexer Worker only inserts/upserts by `dedupeKey` using `$setOnInsert: { read: false }` (never mutating `read` or `readAt`). Express API only executes `$set: { read: true, readAt: new Date() }` scoped by `{ _id, recipientAddress }`.

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `recipientAddress` | `string` | Yes | Target lowercase wallet address |
| `committeeAddress` | `string` | Yes | Related committee address |
| `type` | `string` | Yes | Canonical `NotificationType`: `COLLATERAL_PENDING \| ROUND_DUE_SOON \| ROUND_OVERDUE \| PAYOUT_READY \| DEFAULT_PAUSED \| COLLATERAL_SLASHED \| EXIT_READY` |
| `severity` | `string` | Yes | `INFO \| WARNING \| URGENT` |
| `title` | `string` | Yes | Concise fintech alert headline |
| `message` | `string` | Yes | Plain-English explanation |
| `dedupeKey` | `string` | Yes | e.g., `${committee}:${round}:${wallet}:${type}` |
| `read` | `boolean` | Yes | Default `false` (`$setOnInsert` by Worker; `true` via API) |
| `readAt` | `Date` | No | Set by Express API when marked read |
| `createdAt` | `Date` | Yes | Timestamp |

**Indexes:**
- `{ dedupeKey: 1 }` — **Unique**
- `{ recipientAddress: 1, read: 1, createdAt: -1 }`

---

### 3.9 `ai_analyses` & `ai_qa_logs` *(Owned by Express API)*

#### `ai_analyses` (Multilingual Cached Health & AI Reports)
| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `committeeAddress` | `string` | Yes | Lowercase committee address |
| `language` | `string` | Yes | `"en" \| "ur" \| "roman_ur"` |
| `generatedAtBlock` | `number` | Yes | Exact Fuji block height at which the AI explanation was originally generated |
| `snapshotHash` | `string` | Yes | SHA-256 hash of canonicalized Health Engine JSON (with `BigInt` values as decimal strings; **excludes `asOfBlock` and `asOfTimestamp`**) |
| `financialStatus` | `string` | Yes | `HEALTHY \| WATCH \| AT_RISK \| PAUSED_DEFAULT \| FUNDING_IN_PROGRESS \| FUNDING_AT_RISK \| COMPLETED \| DISSOLVED \| CANCELLED` |
| `healthMetrics` | `object` | Yes | Exact `BigInt`-derived metrics from Financial Health Engine (all integers serialized as decimal strings) |
| `aiSummary` | `object` | Yes | Localized Gemini structured output (`headline`, `statusExplanation`, `irregularities[]`, `recommendedActions[]`, `solvencyCaveat`) |
| `generationSource` | `string` | Yes | `GEMINI \| FALLBACK_TEMPLATE` |
| `modelUsed` | `string` | No | Runtime value of `GEMINI_MODEL` if `GEMINI` |
| `createdAt` | `Date` | Yes | Cache timestamp |
| `expiresAt` | `Date` | Yes | TTL cache expiry (`24h`) |

**Indexes:**
- `{ committeeAddress: 1, snapshotHash: 1, language: 1 }` — **Unique**
- `{ expiresAt: 1 }` — TTL index

#### `ai_qa_logs` (Multilingual Read-Only Copilot Audit Trail)
| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `committeeAddress` | `string` | Yes | Lowercase committee address |
| `userAddress` | `string` | Yes | Authenticated member address |
| `language` | `string` | Yes | `"en" \| "ur" \| "roman_ur"` |
| `question` | `string` | Yes | Sanitized user prompt (max 500 chars) |
| `asOfBlock` | `number` | Yes | Fuji block used by Health Engine |
| `answer` | `string` | Yes | Grounded AI response in requested language |
| `generationSource` | `string` | Yes | `GEMINI \| FALLBACK_TEMPLATE` |
| `createdAt` | `Date` | Yes | Timestamp |

**Indexes:**
- `{ committeeAddress: 1, userAddress: 1, createdAt: -1 }`

---

### 3.10 `sync_state` *(Owned by Indexer Worker)*
Tracks standalone Indexer Worker progress and process liveness.

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `string` | Yes | Fixed key `"fuji-43113"` |
| `chainId` | `number` | Yes | `43113` |
| `factoryAddress` | `string` | Yes | Lowercase `CommitteeFactory` address |
| `lastProcessedBlock` | `number` | Yes | Safe finalized cursor block |
| `workerHeartbeatAt` | `Date` | Yes | Updated every Worker poll cycle (monitored by API `/api/health`) |
| `updatedAt` | `Date` | Yes | Last cursor advance |

---

### 3.11 `sync_requests` *(Owned by Express API — Read-Only by Indexer Worker)*
Decouples `/sync-request` priority hints from the Worker-owned `committees` collection so two processes never write to `committees`.

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `_id` | `ObjectId` | Yes | Primary key |
| `committeeAddress` | `string` | Yes | Lowercase `Committee.sol` address |
| `requestedAt` | `Date` | Yes | Upserted by Express API on `POST /api/committees/:address/sync-request` |
| `expiresAt` | `Date` | Yes | TTL cleanup (`requestedAt + 1 hour`) |

**Indexes:**
- `{ committeeAddress: 1 }` — **Unique**
- `{ requestedAt: -1 }`
- `{ expiresAt: 1 }` — **TTL index** (`expireAfterSeconds: 0`)
