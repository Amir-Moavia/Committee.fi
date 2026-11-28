# Committee.fi

Decentralized rotating savings platform (Pakistani _Committee / BC_) on **Avalanche Fuji C-Chain**, paired with an independent **MongoDB + Express** coordination/indexer architecture, deterministic **`BigInt` Committee Financial Health Engine**, and read-only multilingual **Gemini Flash** intelligence agent (**English**, **Urdu**, and **Roman Urdu**).

> **Testnet Only:** Committee.fi targets **Avalanche Fuji Testnet (Chain ID `43113`)** using `MockUSDC` (`6` decimals). Never commit real private keys, `.env` files, or wallet files.

---

## Repository Structure

```text
committee.fi/
├── contracts/       # Hardhat Solidity (^0.8.24) + OpenZeppelin v5 + Mocha/Chai tests
├── backend/         # Express API (apiServer) + Standalone Indexer Worker (indexerWorker) + Health Engine + Gemini AI
├── frontend/        # React + Vite + Tailwind CSS + ethers.js v6 + Core Wallet UI
├── docs/            # Product, Architecture, Database, Smart Contract, AI & Roadmap specifications
├── eslint.config.mjs
├── .prettierrc.json
└── package.json     # Shared formatting/linting and workspace helper scripts
```

### Contracts Layout (`/contracts`)

- `contracts/contracts/` — Solidity source files (Phase 1)
- `contracts/scripts/` — Deployment & ABI export scripts (Phase 1–2)
- `contracts/test/` — Hardhat TypeScript test suite (Phase 0 smoke test + Phase 1 unit/invariant suites)
- `contracts/utils/` — Supporting Hardhat/testing utilities
- `contracts/deployments/` — Fuji deployment manifests (no private keys)

---

## Prerequisites

- **Node.js:** `>= 20.0.0` (verified with `v20.20.2`)
- **npm:** `>= 10.0.0`
- **MongoDB:** Local instance or MongoDB Atlas URI _(required from Phase 3A onward)_
- **Core Wallet:** Browser extension configured for **Avalanche Fuji Testnet (`43113`)** _(required from Phase 3B onward)_

---

## Installation

1. **Install root linting & formatting dependencies:**

   ```bash
   npm install
   ```

2. **Install smart contract dependencies (Hardhat + OpenZeppelin v5):**

   ```bash
   npm --prefix contracts install
   ```

3. **Install backend & frontend dependencies (optional in Phase 0; required in Phases 3A/3B):**

   ```bash
   npm --prefix backend install
   npm --prefix frontend install
   ```

4. **Create local `.env` files from templates (never commit `.env`):**
   ```bash
   cp contracts/.env.example contracts/.env
   cp backend/.env.example backend/.env
   cp frontend/.env.example frontend/.env
   ```

---

## Running Checks & Tests

### Contracts & Hardhat Environment

```bash
# Compile contracts (Hardhat + Solidity ^0.8.24)
npm run contracts:compile

# Run Hardhat test suite
npm run contracts:test

# Type-check Hardhat TypeScript files
npm run contracts:typecheck

# Lint Solidity & TypeScript in /contracts
npm run contracts:lint
```

### Frontend

```bash
# Start the React + Vite app at http://localhost:5173
npm --prefix frontend run dev

# Validate the frontend
npm --prefix frontend run build
npm --prefix frontend run typecheck
npm --prefix frontend test
```

The frontend targets Avalanche Fuji (`43113`). Its `.env.example` is configured with the current
verified deployment addresses, which are also recorded in `contracts/deployments/fuji.json`. There
is no CommitteeFactory.

### Deploying Contracts to Fuji

The Fuji deployment script deploys a new `MockUSDC` and one `Committee` directly; there is no
CommitteeFactory. It requires a Fuji-only deployer wallet, Fuji test AVAX for gas, and the Committee
configuration values listed in `contracts/.env.example`. The Committee must have 3–5 distinct
members, the creator must be one of them, and payout order must be a permutation of those members.
Contribution and collateral amounts are expressed in mUSDC, with up to 6 decimal places. Each
duration must be between 60 seconds and 365 days.

After filling those values in `contracts/.env`, review them carefully, then run:

```bash
npm --prefix contracts run deploy:fuji
```

This command submits deployment transactions to Fuji. Each run creates a new token and Committee;
it does not reuse an earlier deployment. The script prints both contract addresses and updates
`contracts/deployments/fuji.json`. If you deploy again, update the frontend's
`VITE_MOCK_USDC_ADDRESS` and `VITE_COMMITTEE_ADDRESS` settings to the newly printed addresses.

### Workspace Formatting & Linting

```bash
# Check Prettier formatting across workspace
npm run format:check

# Auto-format files
npm run format

# Run ESLint across TS/JS packages
npm run lint
```

---

## Architecture & Planning Docs

- [PRD.md](docs/PRD.md)
- [ARCHITECTURE.md](docs/ARCHITECTURE.md)
- [DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md)
- [SMART_CONTRACT_DESIGN.md](docs/SMART_CONTRACT_DESIGN.md)
- [AI_AGENT_DESIGN.md](docs/AI_AGENT_DESIGN.md)
- [DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md)
