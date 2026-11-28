// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { JsonRpcSigner, TransactionResponse } from "ethers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app/App";
import type { CommitteeData } from "../hooks/useCommitteeData";

const mocks = vi.hoisted(() => ({
  addresses: {
    committeeAddress: "0x000000000000000000000000000000000000cafe",
    tokenAddress: "0x000000000000000000000000000000000000beef",
  },
  account: "0x0000000000000000000000000000000000000001",
  attackerAddress: "0x000000000000000000000000000000000000dead",
  wallet: {
    account: "0x0000000000000000000000000000000000000001",
    chainId: 43113,
    provider: null,
    available: true,
    connect: vi.fn(),
    disconnect: vi.fn(),
    switchToFuji: vi.fn(),
  },
  queryResult: undefined as unknown,
  readAddresses: [] as unknown[],
  contractCalls: [] as { target: string; method: string; args: unknown[] }[],
  execute: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("ethers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ethers")>();

  return {
    ...actual,
    Contract: class {
      constructor(private readonly target: string) {}

      getFunction(method: string) {
        return (...args: unknown[]) => {
          mocks.contractCalls.push({ target: this.target, method, args });
          return Promise.resolve({ hash: "0xmocktransaction" });
        };
      }
    },
  };
});

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return { ...actual, useQueryClient: () => ({ invalidateQueries: vi.fn() }) };
});

vi.mock("../app/providers", () => ({
  ToastShelf: () => null,
  useDeployment: () => ({
    addresses: mocks.addresses,
    configured: true,
    save: vi.fn(),
    reset: vi.fn(),
  }),
  useTransactions: () => ({
    busy: false,
    execute: mocks.execute,
    notify: mocks.notify,
  }),
  useWallet: () => mocks.wallet,
}));

vi.mock("../components/TransactionActivity", () => ({ TransactionActivity: () => null }));
vi.mock("../components/WalletButton", () => ({ WalletButton: () => null }));
vi.mock("../hooks/useCommitteeData", () => ({
  useCommitteeData: (addresses: unknown) => {
    mocks.readAddresses.push(addresses);
    return mocks.queryResult;
  },
}));
vi.mock("../pages/LandingPage", () => ({ LandingPage: () => null }));

function makeCommitteeData(allowance: bigint): CommitteeData {
  const memberAddresses = [
    mocks.account,
    "0x0000000000000000000000000000000000000002",
    "0x0000000000000000000000000000000000000003",
  ];
  const blockTimestamp = BigInt(Math.floor(Date.now() / 1000));

  return {
    summary: {
      status: 0,
      contribution: 20_000_000n,
      collateral: 40_000_000n,
      memberCount: 3,
      activeMemberCount: 3,
      currentRoundIndex: 0,
      fundingStart: blockTimestamp - 60n,
      fundingDeadline: blockTimestamp + 3_600n,
      roundDuration: 86_400n,
      resolutionDuration: 86_400n,
      proposalId: 0n,
      payoutOrder: memberAddresses,
    },
    members: memberAddresses.map((address) => ({
      address,
      lockedCollateral: 0n,
      claimablePayout: 0n,
      refundableBalance: 0n,
      defaultCount: 0n,
      defaulted: false,
      expelled: false,
      receivedPayout: false,
      deposited: false,
    })),
    rounds: memberAddresses.map((recipient) => ({
      status: 0,
      recipient,
      deadline: blockTimestamp + 3_600n,
      resolutionDeadline: blockTimestamp + 7_200n,
      pot: 0n,
      shortfall: 0n,
      payoutExecuted: false,
      settledMemberCount: 0,
      obligations: [false, false, false],
      memberShortfalls: [0n, 0n, 0n],
    })),
    proposal: null,
    blockTimestamp,
    walletIsMember: true,
    walletDefaulted: false,
    walletExpelled: false,
    walletBalance: 100_000_000n,
    nativeBalance: 1n,
    allowance,
    walletLockedCollateral: 0n,
    walletClaimable: 0n,
    walletRefundable: 0n,
  };
}

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}</output>;
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Could not find button "${label}".`);
  return button;
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readAddresses.length = 0;
  mocks.contractCalls.length = 0;
  mocks.queryResult = {
    data: makeCommitteeData(0n),
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  };
  mocks.execute.mockImplementation(
    async (_label: string, action: (signer: JsonRpcSigner) => Promise<TransactionResponse>) => {
      await action({} as JsonRpcSigner);
    },
  );
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function openAttackerCommitteeRoute() {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[`/committees/${mocks.attackerAddress}`]}>
        <App />
        <CurrentPath />
      </MemoryRouter>,
    );
  });
}

describe("Committee address route safety", () => {
  it("redirects an arbitrary Committee URL and keeps reads and approvals on configured addresses", async () => {
    await openAttackerCommitteeRoute();

    expect(container.querySelector("[data-testid='current-path']")?.textContent).toBe("/dashboard");
    expect(container.textContent).toContain("Committee · 0x0000…cafe");
    expect(mocks.readAddresses.length).toBeGreaterThan(0);
    expect(mocks.readAddresses.every((addresses) => addresses === mocks.addresses)).toBe(true);

    await act(async () => {
      findButton(container, "Approve 40 mUSDC").click();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(mocks.contractCalls).toEqual([
      {
        target: mocks.addresses.tokenAddress,
        method: "approve",
        args: [mocks.addresses.committeeAddress, 40_000_000n],
      },
    ]);
  });

  it("sends Committee actions to the configured deployment after route redirection", async () => {
    mocks.queryResult = {
      data: makeCommitteeData(40_000_000n),
      error: null,
      isLoading: false,
      refetch: vi.fn(),
    };

    await openAttackerCommitteeRoute();

    expect(container.querySelector("[data-testid='current-path']")?.textContent).toBe("/dashboard");
    expect(mocks.readAddresses.every((addresses) => addresses === mocks.addresses)).toBe(true);

    await act(async () => {
      findButton(container, "Deposit collateral").click();
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(mocks.contractCalls).toEqual([
      {
        target: mocks.addresses.committeeAddress,
        method: "depositCollateral",
        args: [],
      },
    ]);
  });
});
