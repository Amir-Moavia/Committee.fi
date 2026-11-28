# Committee.fi — System & Application Architecture

**Version:** 1.1  
**Scope:** End-to-End Application, Frontend, Backend API, Standalone Indexer Worker, Avalanche C-Chain Integration & Security Architecture  

---

## 1. Architectural Philosophy & Source-of-Truth Boundaries

Committee.fi uses a **Strict Layered Trust Architecture** with isolated runtime responsibilities. Financial custody and state transitions live exclusively on **Avalanche Fuji C-Chain**. The user-facing **Express API** and **Blockchain Indexer Worker** run as **two independent processes** sharing TypeScript domain packages, with MongoDB used strictly for off-chain coordination, event projections, notifications, and AI audit logs.

```mermaid
flowchart TB
    subgraph Client["Presentation Layer (React + Vite + Tailwind + ethers.js)"]
        UI["Fintech Web App\n(Dashboard, Draft/Wizard, Workspace, AI Copilot)"]
        Wallet["Core Wallet\n(EIP-6963 / EIP-1193 Signer)"]
    end

    subgraph Chain["Truth & Custody Layer (Avalanche Fuji C-Chain — Chain ID 43113)"]
        Factory["CommitteeFactory.sol"]
        Pool["Committee.sol (Isolated per Circle)"]
        Token["MockUSDC.sol (ERC-20, 6 decimals)"]
    end

    subgraph APIProc["Express API Process (Stateless HTTP Server)"]
        API["REST API + SIWE Auth Middleware"]
        HealthEngine["Deterministic Financial Health Engine\n(BigInt Math over Live On-Chain RPC)"]
        AIAdapter["Read-Only Gemini Flash Adapter\n(EN / Urdu / Roman Urdu)"]
    end

    subgraph WorkerProc["Separate Indexer Worker Process (Independent Process)"]
        Indexer["Fuji Event Indexer & RPC Reconciler"]
        Notifier["Deadline & Irregularity Reminder Engine"]
    end

    subgraph Data["Off-Chain Persistence (MongoDB)"]
        DB[("Users, Drafts, Projections,\nOn-Chain Event Log, Notifications, AI Logs, Sync State")]
    end

    subgraph External["External Services"]
        Gemini["Google Gemini API\n(Configurable GEMINI_MODEL)"]
        Explorer["Snowtrace / Routescan Fuji Explorer"]
    end

    UI <-->|"Direct Read-Only RPC\n(Live Balances, Allowances, Deadlines)"| Chain
    UI -->|"User-Signed Financial Txs"| Wallet
    Wallet -->|"Broadcast Signed Txs"| Chain
    UI <-->|"Authenticated REST (SIWE JWT)\nDrafts, Projections, Health & AI"| API
    UI -.->|"Tx Verification Links"| Explorer

    API <--> DB
    API --> HealthEngine
    HealthEngine -->|"Verified Contract Views (asOfBlock)"| Chain
    HealthEngine --> AIAdapter
    AIAdapter <-->|"Structured Prompt / JSON\n(No Keys, No Write Tools)"| Gemini

    Indexer -->|"Poll Logs & Reconcile Views"| Chain
    Indexer -->|"Single-Writer Projection Upserts"| DB
    Notifier <--> DB
```

### Core Architectural Invariants
1. **No Backend Custody or Relayers for Funds:** Neither the Express API nor the Indexer Worker holds member private keys, executes `transferFrom`, or signs financial transactions. Every `approve`, collateral lock, contribution, payout claim, cure, vote, and withdrawal is signed directly in the user's **Core Wallet**.
2. **Independent Process Separation (API vs. Indexer Worker):**
   - The **Express API Process** serves HTTP requests, manages SIWE auth and off-chain invite drafts, runs the live **Committee Financial Health Engine** against Fuji RPC, and calls Gemini. It **never** polls blockchain logs or mutates indexed projection collections (`committees`, `committee_members`, `rounds`, `onchain_events`, `sync_state`).
   - The **Indexer Worker Process** runs independently, polling Avalanche Fuji logs, reconciling contract states, updating `sync_state`, and generating deduplicated `notifications`. Single-writer ownership prevents multi-process race conditions.
3. **MongoDB Is Never Financial Truth:** All financial balances and eligibility checks read directly from Avalanche Fuji RPC (`Frontend` for tx pre-flight; `Committee Financial Health Engine` for health metrics and AI grounding).
4. **Isolated Blast Radius Per Circle:** Each committee is deployed as an independent `Committee.sol` contract via `CommitteeFactory.sol`.

---

## 2. Complete Data & Control Flows

### 2.1 Financial Write Flow (User -> Core Wallet -> Avalanche -> Indexer -> UI)
1. Frontend queries live contract state (`ethers.js` `JsonRpcProvider`) to verify eligibility (member check, `hasContributed == false`, `block.timestamp <= deadline`, `MockUSDC` allowance & balance).
2. If `allowance < requiredAmount`, UI guides user through standard ERC-20 `MockUSDC.approve(committeeAddress, exactAmount)` via Core Wallet (no EIP-2612 `permit`).
3. User signs the target contract transaction (e.g., `Committee.contribute()`) in Core Wallet.
4. Frontend awaits `tx.wait(1)` on Avalanche Fuji (~2 seconds finality) and immediately re-fetches live on-chain state via `ethers.js`.
5. Frontend optionally sends `POST /api/committees/:address/sync-request`, upserting `sync_requests.requestedAt` (owned solely by Express API) so the independent **Indexer Worker** picks up the priority hint on its fast cycle (`1–2s`) to update MongoDB projections and clear pending reminders.

### 2.2 Deterministic Financial Health & Multilingual AI Flow
1. User opens `/committees/:id` or asks a question in the AI Copilot drawer (selecting `en`, `ur`, or `roman_ur`).
2. Express API invokes the **Committee Financial Health Engine**, which queries live `Committee.sol` contract views (`getCommitteeSummary`, `getAllMembersState`, `getRoundState`) at a verified Fuji block (`asOfBlock`) and joins non-financial member aliases/timestamps from MongoDB (checking `committeeSyncedBlock >= asOfBlock`, otherwise omitting stale near-deadline lateness signals).
3. Using strict **`BigInt` integer arithmetic** (serialized as decimal strings), the Health Engine calculates:
   - Payment completion percentage
   - Collateral coverage ratio
   - Outstanding contribution exposure
   - Number of defaulted members
   - Number of pending contributions
   - Deterministic committee financial status
4. If cached in `ai_analyses` for `(committeeAddress, snapshotHash, language)` (where `snapshotHash` excludes `asOfBlock`), the Express API returns the cached summary alongside both `asOfBlock` (current verified block) and `cachedFromBlock` (block when Gemini originally generated the explanation). Otherwise, the configurable **Gemini Flash** adapter (`GEMINI_MODEL`) translates the verified metrics snapshot into the requested language (**English**, **Urdu**, or **Roman Urdu**), strictly verified by a numeric grounding guard.

---

## 3. Frontend Architecture & Page Structure

### 3.1 Tech Stack & Modular Structure
- **Framework:** React 18+ with TypeScript and Vite
- **Styling:** Tailwind CSS with institutional fintech tokens (high-contrast surfaces, semantic status badges, `tabular-nums` alignment for all balances, ratios, and countdowns; clean RTL layout support for Urdu AI responses)
- **Web3 Client:** `ethers` v6 (`BrowserProvider` from Core Wallet for signing; configurable Fuji `JsonRpcProvider` for live reads)
- **Server & Chain State:** `@tanstack/react-query` separating live on-chain queries from API projection queries

```text
frontend/src/
├── app/                   # Router, providers (WalletProvider, QueryClient, Toast)
├── config/                # Fuji chain config (43113), contract ABIs, addresses
├── lib/
│   ├── wallet/            # Core Wallet EIP-6963 discovery, chain switch, SIWE sign-in
│   ├── contracts/         # Typed ethers v6 wrappers for Factory, Committee, MockUSDC
│   └── formatters/        # BigInt 6-decimal formatters, bps -> %, countdowns
├── components/
│   ├── layout/            # TopNav (Network/Wallet/Faucet pill), Sidebar, Testnet banner
│   ├── fintech/           # MetricCard, StatusBadge, CoverageMeter, TxStepperModal
│   ├── committee/         # RoundTimeline, MemberLedgerTable, DefaultResolutionPanel, HealthMetricsPanel
│   └── ai/                # HealthBanner, IrregularityCard, ReadOnlyCopilotDrawer (EN/UR/Roman UR)
└── pages/
    ├── LandingPage.tsx
    ├── DashboardPage.tsx
    ├── CreateCommitteePage.tsx
    ├── CommitteeWorkspacePage.tsx
    ├── InviteJoinPage.tsx
    ├── ActivityPage.tsx
    └── SettingsPage.tsx
```

### 3.2 Page Structure & Responsibilities

| Route | Page | Primary Responsibilities |
| :--- | :--- | :--- |
| `/` | **Landing & Overview** | Explains decentralized Pakistani Committee (BC) mechanics, collateral coverage tiers, testnet scope, and Core Wallet connection. |
| `/dashboard` | **Portfolio Dashboard** | Summary metrics (Total Locked Collateral, Active Circles, Next Due Date, Claimable Payouts), active circle cards, active drafts pending deployment, priority reminders, and `MockUSDC` Faucet trigger. |
| `/committees/create` | **Draft & Deploy Wizard** | Step-by-step off-chain Invitation Draft setup (`N` 3–5, `C`, `1x..(N-1)x` Collateral Coverage Meter, round duration, payout order slots), shareable invite links, slot confirmation tracker, and final Core Wallet `CommitteeFactory.createCommittee()` deployment once all `N` slots are confirmed. |
| `/committees/:id` | **Committee Workspace** | Hero header with Fuji verification & status badge; **Deterministic Financial Health Panel**; Round-by-Round Timeline; Context-aware Action Card (`depositCollateral` / `contribute` / `claimPayout` / `settleRound` / Default Resolution); Member & Collateral Ledger; On-Chain Audit Log; Embedded Multilingual **AI Intelligence Drawer** (`EN` / `Urdu` / `Roman Urdu`). |
| `/invite/:code` | **Invite Onboarding** | Displays off-chain draft terms (or deployed contract terms), shows assigned payout round, lets invitee connect Core Wallet + confirm slot via SIWE, and transitions to `depositCollateral()` once deployed. |
| `/activity` | **Notifications & Ledger** | Unified feed of deadline/default reminders and user's verified on-chain events across all circles with Snowtrace links. |
| `/settings` | **Profile & Preferences** | Wallet session management, off-chain display alias, preferred AI language (`en`, `ur`, `roman_ur`), reminder preferences, and testnet disclaimers. |

### 3.3 Fintech Transaction UX Standard
Every financial mutation uses **`TxStepperModal`**:
1. **Pre-Flight Check:** Validates Fuji network (`43113`), `AVAX` gas balance, `MockUSDC` (`6` decimals) balance, and live contract state.
2. **Standard ERC-20 `approve` Step (when needed):** Requests exact allowance (`C`, `K`, or `shortfall`—never `MaxUint256` by default and never EIP-2612 `permit`).
3. **Contract Execution:** Prompts Core Wallet signature -> awaits `tx.wait(1)` -> displays confirmed badge + Snowtrace link -> triggers `sync-request` hint + live RPC refresh.

---

## 4. Backend Architecture & Process Responsibilities

### 4.1 Modular Multi-Process Layout (`backend/`)
Both processes live in the `/backend` codebase, share typed models/config/ABIs, and launch independently (`start:api` vs `start:indexer`):

```text
backend/src/
├── config/                # Zod-validated env (FUJI_RPC_URL, GEMINI_MODEL, MONGODB_URI, JWT_SECRET)
├── db/                    # MongoDB connection & Mongoose/collection schemas
├── blockchain/            # Read-only ethers v6 Fuji RPC provider + contract ABI bindings
├── modules/
│   ├── auth/              # Nonce generation, ethers.verifyMessage, SIWE JWT issuance
│   ├── users/             # Profile aliases, preferred AI language, notification prefs
│   ├── drafts/            # Off-chain invitation drafts, slot confirmation, link deployed address
│   ├── committees/        # Read projections, sync-request hint flag
│   ├── health/            # Deterministic Committee Financial Health Engine (BigInt + live RPC)
│   ├── notifications/     # Reminder retrieval, mark-as-read
│   └── ai/                # Grounded context builder, configurable Gemini Flash adapter, EN/UR/Roman UR templates
├── worker/
│   ├── eventIndexer.ts    # Independent polling worker for Fuji getLogs -> MongoDB
│   ├── reconciler.ts      # Periodic + priority sync_requests view reconciliation
│   └── reminderJob.ts     # Threshold reminder generator (deduplicated)
├── apiServer.ts           # Express app entrypoint (Process 1)
└── indexerWorker.ts       # Standalone blockchain indexer entrypoint (Process 2)
```

### 4.2 Express API Contract Summary (Process 1)

| Domain | Endpoint | Auth | Responsibility |
| :--- | :--- | :--- | :--- |
| **Auth** | `GET /api/auth/nonce` | Public | Issues single-use SIWE nonce (`5m` TTL) for wallet address |
| **Auth** | `POST /api/auth/verify` | Public | Verifies wallet signature (`ethers.verifyMessage`), issues JWT/cookie |
| **Users** | `GET /api/users/me` | Auth | Returns profile, preferred AI language (`en \| ur \| roman_ur`), notification prefs |
| **Users** | `PATCH /api/users/me` | Auth | Updates display alias, preferred AI language, and reminder preferences |
| **Drafts** | `POST /api/drafts` | Auth | Creates off-chain invite draft for 3–5 members before deployment |
| **Drafts** | `GET /api/drafts` | Auth | Lists drafts created by or inviting the authenticated user |
| **Drafts** | `GET /api/drafts/:code` | Public | Fetches invite draft details for `/invite/:code` preview |
| **Drafts** | `POST /api/drafts/:code/confirm` | Auth | Confirms authenticated wallet address into a draft slot |
| **Drafts** | `PATCH /api/drafts/:code/link-contract` | Auth (Creator) | Links deployed Fuji `committeeAddress` to draft after factory tx confirms |
| **Committees** | `GET /api/committees` | Auth | Lists committees where user is creator or member (from indexed projections) |
| **Committees** | `GET /api/committees/:address` | Optional Auth | Returns synced projection, round timeline, events, and `lastSyncedBlock` |
| **Committees** | `POST /api/committees/:address/sync-request` | Auth | Upserts `sync_requests.requestedAt` priority hint for the independent Indexer Worker |
| **Health Engine** | `GET /api/committees/:address/health` | Auth (Member) | Runs live on-chain `BigInt` **Committee Financial Health Engine** (`asOfBlock`) |
| **AI Agent** | `GET /api/committees/:address/ai/summary?lang=en\|ur\|roman_ur` | Auth (Member) | Returns verified Health Engine metrics (`asOfBlock`) + Gemini Flash explanation (`cachedFromBlock` if cached) |
| **AI Agent** | `POST /api/committees/:address/ai/ask` | Auth (Member) | Read-only multilingual Q&A grounded in verified Health Engine metrics (`{ question, lang }`) |
| **Notifications** | `GET /api/notifications` | Auth | Lists unread/recent deadline, default, and payout reminders |
| **Notifications** | `PATCH /api/notifications/:id/read` | Auth | Marks notification `read: true, readAt` (API-owned fields only) |
| **Health** | `GET /api/health` | Public | Reports API health, MongoDB status, and Indexer Worker `lastProcessedBlock` / heartbeat |

### 4.3 Standalone Indexer Worker Responsibilities (Process 2)
- Runs as an independent OS process (`node dist/indexerWorker.js`).
- Polls `CommitteeFactory` and active `Committee` logs from `FUJI_RPC_URL` (`lastProcessedBlock + 1` to `latestBlock - 1`), persisting `onchain_events` idempotently by `(txHash, logIndex)`.
- Reads `sync_requests` where `requestedAt > committees.lastSyncedAt` within `1–2s` and periodically reconciles active/paused committees via `getCommitteeSummary()` + `getAllMembersState()` + `getRoundState()`.
- Runs `ReminderJob` on a scheduled interval to upsert deduplicated `notifications` (`$setOnInsert: { read: false }`).

---

## 5. Avalanche Integration Architecture

- **Network:** Avalanche Fuji C-Chain Testnet (`chainId: 43113` / `0xa869`)
- **RPC Configuration:** Configurable via environment variables (`FUJI_RPC_URL`, defaulting to public Avalanche Fuji RPC `https://api.avax-test.network/ext/bc/C/rpc`, with optional `FUJI_FALLBACK_RPC_URL`). Never hardcoded in source code.
- **Core Wallet Discovery:** EIP-6963 (`app.core`) prioritized over `window.avalanche` / `window.ethereum`, enforcing chain `43113` via `wallet_switchEthereumChain` / `wallet_addEthereumChain`.
- **Explorer Links:** All transaction hashes and contract addresses link to Snowtrace Fuji Testnet (`https://testnet.snowtrace.io`).
- **Block Finality:** Avalanche ~2-second block finality allows `tx.wait(1)` confirmation in the UI, while the Indexer Worker reads up to `latestBlock - 1` (`1`-block safety margin).

---

## 6. Security Considerations (Application & Infrastructure)

| Layer | Threat | Mitigation |
| :--- | :--- | :--- |
| **Frontend / Wallet** | Signing tx against stale DB state | Always perform live `ethers.js` RPC `view` validation right before opening Core Wallet prompt. |
| **Frontend / Wallet** | Excessive ERC-20 token approvals | Standard `approve` strictly for exact required `C`, `K`, or `shortfall`; never `MaxUint256` and no `permit`. |
| **Frontend / Network** | Accidental mainnet transaction | Hard-gate all write buttons unless `providerChainId === 43113n`. |
| **Backend Auth** | Spoofed wallet addresses | Mandatory SIWE nonce + `ethers.verifyMessage`; server trusts only `req.user.address` from verified JWT. |
| **Process Isolation** | Duplicate event writes or API slowdown | Separate `indexerWorker` holds exclusive write responsibility for indexed collections; Express API stays fast & stateless. |
| **Health Engine & AI** | Hallucinated balances or prompt injection | All financial metrics calculated deterministically in `BigInt` from live on-chain views; untrusted strings sandboxed; AI has zero keys/tools. |
| **Secrets Management** | Key or model config sprawl | Zod-validated `.env` (`GEMINI_MODEL`, `FUJI_RPC_URL`, `GEMINI_API_KEY`, `JWT_SECRET`); deployer key never loaded in API or Worker. |
