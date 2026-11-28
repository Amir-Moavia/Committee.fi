import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleDollarSign,
  Clock3,
  Coins,
  ExternalLink,
  Fingerprint,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  WalletCards,
} from "lucide-react";
import { Contract, getAddress, isAddress, type JsonRpcSigner } from "ethers";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useDeployment, useTransactions, useWallet } from "../app/providers";
import { COMMITTEE_ABI, MOCK_USDC_ABI } from "../config/abis";
import { FUJI_CHAIN_ID, FUJI_EXPLORER_URL } from "../config/network";
import { useCommitteeData } from "../hooks/useCommitteeData";
import {
  COMMITTEE_STATUS,
  coverageDescription,
  formatCountdown,
  formatNativeAmount,
  formatTokenAmount,
  ROUND_STATUS,
  shortAddress,
} from "../lib/formatters";
import { explainError } from "../lib/errors";
import { TransactionActivity } from "../components/TransactionActivity";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const FUNDING_STATUS = 0n;
const CANCELLED_STATUS = 5n;

function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: typeof Coins;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <article className="metric-card">
      <div className="metric-icon">
        <Icon size={18} />
      </div>
      <p className="eyebrow">{label}</p>
      <p className="metric-value">{value}</p>
      <p className="metric-detail">{detail}</p>
    </article>
  );
}

function AddressConfiguration() {
  const deployment = useDeployment();
  const { notify } = useTransactions();
  const [committeeAddress, setCommitteeAddress] = useState(deployment.addresses.committeeAddress);
  const [tokenAddress, setTokenAddress] = useState(deployment.addresses.tokenAddress);
  const [error, setError] = useState("");

  useEffect(() => {
    setCommitteeAddress(deployment.addresses.committeeAddress);
    setTokenAddress(deployment.addresses.tokenAddress);
  }, [deployment.addresses]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (
      !isAddress(committeeAddress) ||
      committeeAddress.toLowerCase() === ZERO_ADDRESS ||
      !isAddress(tokenAddress) ||
      tokenAddress.toLowerCase() === ZERO_ADDRESS
    ) {
      setError("Enter valid, non-zero Committee and MockUSDC addresses.");
      return;
    }
    try {
      deployment.save({ committeeAddress, tokenAddress });
      notify(
        "success",
        "Contract addresses saved",
        "Addresses are stored locally in this browser.",
      );
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "The address configuration could not be saved.",
      );
    }
  }

  return (
    <section className="panel" id="contract-configuration">
      <div className="panel-heading">
        <div className="flex items-start gap-3">
          <div className="panel-icon">
            <Fingerprint size={19} />
          </div>
          <div>
            <p className="eyebrow">Connect a deployment</p>
            <h2 className="section-title">Contract configuration</h2>
          </div>
        </div>
        {deployment.configured && (
          <button
            className="text-sm font-semibold text-slate-500 hover:text-slate-900"
            onClick={deployment.reset}
            type="button"
          >
            Reset to environment
          </button>
        )}
      </div>
      <div className="configuration-note">
        <CircleAlert size={18} />
        <p>
          No deployed addresses are bundled with this app. Enter addresses from a verified Fuji
          deployment; the app reads live state and never creates or guesses contract addresses.
        </p>
      </div>
      <form className="mt-5 grid gap-4 lg:grid-cols-[1fr_1fr_auto]" onSubmit={submit}>
        <label className="field-label">
          Committee contract
          <input
            className="field-input font-mono"
            autoComplete="off"
            placeholder="0x…"
            value={committeeAddress}
            onChange={(event) => setCommitteeAddress(event.target.value.trim())}
          />
        </label>
        <label className="field-label">
          MockUSDC token
          <input
            className="field-input font-mono"
            autoComplete="off"
            placeholder="0x…"
            value={tokenAddress}
            onChange={(event) => setTokenAddress(event.target.value.trim())}
          />
        </label>
        <button className="button button-primary self-end" type="submit">
          Load contract
        </button>
      </form>
      {error && <p className="form-error mt-3">{error}</p>}
      <p className="mt-3 text-xs leading-5 text-slate-500">
        Addresses are saved only in this browser. Chain ID is fixed to Fuji (43113); verify both
        addresses before signing any transaction.
      </p>
    </section>
  );
}

function ReadStateError({ message }: { message: string }) {
  return (
    <div className="configuration-note configuration-error mt-5" role="alert">
      <CircleAlert size={18} />
      <p>
        Live contract data could not be loaded from Fuji RPC. {message} Check the addresses and RPC
        availability. No sample values are shown.
      </p>
    </div>
  );
}

function LoadingPanel() {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {Array.from({ length: 3 }, (_, index) => (
        <div className="metric-card skeleton-card" key={index} aria-label="Loading contract data">
          <div className="skeleton-line w-10" />
          <div className="skeleton-line mt-5 w-24" />
          <div className="skeleton-line mt-3 h-8 w-40" />
          <div className="skeleton-line mt-3 w-32" />
        </div>
      ))}
    </div>
  );
}

function ActionButton({
  label,
  icon: Icon,
  onClick,
  disabled,
  variant = "primary",
}: {
  label: string;
  icon: typeof ArrowRight;
  onClick: () => void;
  disabled?: boolean;
  variant?: "primary" | "secondary";
}) {
  return (
    <button
      className={`button ${variant === "primary" ? "button-primary" : "button-secondary"} w-full justify-center`}
      onClick={onClick}
      disabled={disabled}
      type="button"
    >
      {disabled ? <LoaderCircle className="animate-spin" size={16} /> : <Icon size={16} />}
      {label}
    </button>
  );
}

export function DashboardPage() {
  const deployment = useDeployment();
  const wallet = useWallet();
  const transactions = useTransactions();
  const queryClient = useQueryClient();
  const [clock, setClock] = useState(() => BigInt(Math.floor(Date.now() / 1000)));

  useEffect(() => {
    const interval = window.setInterval(
      () => setClock(BigInt(Math.floor(Date.now() / 1000))),
      10_000,
    );
    return () => window.clearInterval(interval);
  }, []);

  const addresses = deployment.addresses;
  const dataQuery = useCommitteeData(addresses, wallet.account);
  const data = dataQuery.data;
  const currentRound = data?.rounds[data.summary.currentRoundIndex];
  const accountMember = data?.members.find(
    (member) => member.address.toLowerCase() === wallet.account?.toLowerCase(),
  );
  const isTerminal = data ? [3, 4, 5].includes(data.summary.status) : false;
  const now = data?.blockTimestamp ?? clock;
  const allCurrentObligationsSatisfied =
    Boolean(data && currentRound) &&
    data!.members.every((member, index) => member.expelled || currentRound!.obligations[index]);
  const currentRecipient =
    data && currentRound && wallet.account
      ? currentRound.recipient.toLowerCase() === wallet.account.toLowerCase()
      : false;
  const currentRoundReady =
    data &&
    currentRound &&
    data.summary.status === 1 &&
    currentRound.status === 1 &&
    (allCurrentObligationsSatisfied || now > currentRound.deadline);
  const expectedExitBalance = data
    ? data.walletRefundable +
      data.walletClaimable +
      (data.walletIsMember && !data.walletDefaulted && !data.walletExpelled
        ? data.walletLockedCollateral
        : 0n)
    : 0n;
  const tokenBalanceLow = Boolean(
    data &&
    ((data.summary.status === 0 && data.walletBalance < data.summary.collateral) ||
      (data.summary.status === 1 && data.walletBalance < data.summary.contribution)),
  );
  const onFuji = wallet.chainId === FUJI_CHAIN_ID;
  const canTransact = Boolean(wallet.account && onFuji && !transactions.busy);
  const explorerCommittee = `${FUJI_EXPLORER_URL}/address/${addresses.committeeAddress}`;

  async function refresh() {
    await dataQuery.refetch();
    await queryClient.invalidateQueries({ queryKey: ["committee-data"] });
  }

  async function execute(
    label: string,
    action: (signer: JsonRpcSigner) => Promise<import("ethers").TransactionResponse>,
  ) {
    await transactions.execute(label, action, refresh);
  }

  function approve(amount: bigint, label: string) {
    return execute(label, async (signer) => {
      const token = new Contract(addresses.tokenAddress, MOCK_USDC_ABI, signer);
      return token.getFunction("approve")(addresses.committeeAddress, amount);
    });
  }

  function sendCommitteeAction(
    name:
      "depositCollateral" | "contribute" | "settleRound" | "claimPayout" | "withdrawExitBalances",
    label: string,
  ) {
    return execute(label, async (signer) => {
      const committee = new Contract(addresses.committeeAddress, COMMITTEE_ABI, signer);
      return committee.getFunction(name)();
    });
  }

  async function assertCancellationPreflight(
    signer: JsonRpcSigner,
    expectedAccount: string,
  ): Promise<void> {
    const signerAddress = getAddress(await signer.getAddress());
    if (signerAddress !== getAddress(expectedAccount)) {
      throw new Error("The connected wallet changed. Reconnect the intended committee member.");
    }

    const provider = signer.provider;
    if (!provider) throw new Error("The connected wallet provider is unavailable.");
    const network = await provider.getNetwork();
    if (network.chainId !== BigInt(FUJI_CHAIN_ID)) {
      throw new Error("Switch the connected wallet to Avalanche Fuji (43113).");
    }

    const code = await provider.getCode(addresses.committeeAddress);
    if (code === "0x") {
      throw new Error("No Committee contract code exists at the configured address on Fuji.");
    }

    const committee = new Contract(addresses.committeeAddress, COMMITTEE_ABI, signer);
    const status = BigInt(await committee.getFunction("status")());
    if (status !== FUNDING_STATUS) {
      throw new Error(`Cancellation requires FUNDING status; current status is ${status}.`);
    }

    const fundingDeadline = BigInt(await committee.getFunction("fundingDeadline")());
    const latestBlock = await provider.getBlock("latest");
    if (!latestBlock) throw new Error("Fuji did not return the latest block.");
    if (BigInt(latestBlock.timestamp) <= fundingDeadline) {
      throw new Error("The funding deadline has not passed yet.");
    }

    const isMember = await committee.getFunction("isMember")(signerAddress);
    if (isMember !== true) {
      throw new Error("The connected wallet is not a member of this Committee.");
    }

    await committee.getFunction("cancelCommittee").staticCall();
  }

  async function cancelCommittee(): Promise<void> {
    const account = wallet.account;
    const provider = wallet.provider;
    if (!account || !provider) {
      transactions.notify("error", "Cancellation preflight failed", "Connect a wallet first.");
      return;
    }
    if (wallet.chainId !== FUJI_CHAIN_ID) {
      transactions.notify(
        "error",
        "Cancellation preflight failed",
        "Switch the connected wallet to Avalanche Fuji (43113).",
      );
      return;
    }

    try {
      const signer = await provider.getSigner(account);
      await assertCancellationPreflight(signer, account);
    } catch (error) {
      transactions.notify("error", "Cancellation preflight failed", explainError(error));
      return;
    }

    const approved = window.confirm(
      `Cancel this Committee on Avalanche Fuji?\n\nCommittee: ${addresses.committeeAddress}\nConnected wallet: ${account}\n\nCancellation does not transfer or refund funds. Members must withdraw eligible balances separately.`,
    );
    if (!approved) return;

    await transactions.execute(
      "Cancel Committee",
      async (signer) => {
        await assertCancellationPreflight(signer, account);
        const committee = new Contract(addresses.committeeAddress, COMMITTEE_ABI, signer);
        return committee.getFunction("cancelCommittee")();
      },
      async () => {
        try {
          const currentProvider = wallet.provider;
          if (!currentProvider) throw new Error("The wallet provider is unavailable.");
          const network = await currentProvider.getNetwork();
          if (network.chainId !== BigInt(FUJI_CHAIN_ID)) {
            throw new Error("The wallet is no longer connected to Avalanche Fuji (43113).");
          }
          const committee = new Contract(
            addresses.committeeAddress,
            COMMITTEE_ABI,
            currentProvider,
          );
          const status = BigInt(await committee.getFunction("status")());
          if (status !== CANCELLED_STATUS) {
            throw new Error(`Expected CANCELLED status (5), but the contract reports ${status}.`);
          }
        } catch (error) {
          transactions.notify(
            "error",
            "Post-transaction verification failed",
            `The transaction was confirmed, but cancellation status could not be verified: ${explainError(error)}`,
          );
          return;
        }

        try {
          await refresh();
        } catch (error) {
          transactions.notify(
            "error",
            "Committee cancelled; dashboard refresh failed",
            explainError(error),
          );
          return;
        }
        transactions.notify(
          "success",
          "Committee cancellation verified",
          "The Fuji Committee status is CANCELLED.",
        );
      },
    );
  }

  async function faucet() {
    await execute("Request test mUSDC", async (signer) => {
      const token = new Contract(addresses.tokenAddress, MOCK_USDC_ABI, signer);
      return token.getFunction("faucet")();
    });
  }

  return (
    <main className="page-shell">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Your on-chain overview</p>
          <h1 className="page-title">Dashboard</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
            Live Fuji contract state, read directly from the Committee and MockUSDC contracts.
          </p>
        </div>
        {data && (
          <a
            className="button button-secondary hidden sm:inline-flex"
            href={explorerCommittee}
            target="_blank"
            rel="noreferrer"
          >
            View on Snowtrace <ExternalLink size={15} />
          </a>
        )}
      </div>

      {!deployment.configured && <AddressConfiguration />}
      {deployment.configured && (
        <div className="mt-6">
          <AddressConfiguration />
        </div>
      )}

      {deployment.configured && dataQuery.isLoading && (
        <div className="mt-6">
          <LoadingPanel />
        </div>
      )}
      {deployment.configured && dataQuery.error && (
        <ReadStateError
          message={
            dataQuery.error instanceof Error ? dataQuery.error.message : "Unknown RPC error."
          }
        />
      )}

      {data && currentRound && (
        <>
          <section className="overview-banner">
            <div className="flex min-w-0 items-center gap-4">
              <div className="overview-logo">
                <span>C</span>
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-lg font-bold text-white">
                    Committee · {shortAddress(addresses.committeeAddress)}
                  </h2>
                  <span className={`state-pill state-${data.summary.status}`}>
                    {COMMITTEE_STATUS[data.summary.status] ?? "Unknown state"}
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-300">
                  {data.summary.memberCount} scheduled members · payout order fixed at deployment
                </p>
              </div>
            </div>
            <div className="overview-network">
              <span className="online-dot" />
              Fuji ·{" "}
              {data.summary.status === 0
                ? "Funding"
                : `Round ${data.summary.currentRoundIndex + 1}`}
            </div>
          </section>

          {!wallet.account && (
            <div className="configuration-note mt-5">
              <WalletCards size={18} />
              <p>Connect a wallet to see your mUSDC balance and access member transactions.</p>
            </div>
          )}
          {wallet.account && !onFuji && (
            <div className="configuration-note configuration-warning mt-5">
              <CircleAlert size={18} />
              <p>
                Your wallet is on chain {wallet.chainId ?? "unknown"}. Switch to Avalanche Fuji
                (43113) before signing.
              </p>
            </div>
          )}

          <section className="metric-grid mt-5">
            <MetricCard
              icon={Coins}
              label="Contribution"
              value={`${formatTokenAmount(data.summary.contribution)} mUSDC`}
              detail="Fixed amount per active member, each round"
            />
            <MetricCard
              icon={LockKeyhole}
              label="Collateral"
              value={`${formatTokenAmount(data.summary.collateral)} mUSDC`}
              detail={`${data.summary.collateral === BigInt(data.summary.memberCount - 1) * data.summary.contribution ? "Full" : "Partial"} coverage · ${coverageDescription(data.summary.collateral, data.summary.contribution)} · ${(
                data.summary.collateral / data.summary.contribution
              ).toString()} full missed contribution(s) covered`}
            />
            <MetricCard
              icon={Activity}
              label="Current round"
              value={`${data.summary.currentRoundIndex + 1} of ${data.summary.memberCount}`}
              detail={`${data.summary.activeMemberCount} active members · ${ROUND_STATUS[currentRound.status] ?? "Unknown"}`}
            />
          </section>

          <div className="workspace-grid mt-5">
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Round {data.summary.currentRoundIndex + 1}</p>
                  <h2 className="section-title">Contribution progress</h2>
                </div>
                <span className={`state-pill state-${data.summary.status}`}>
                  {COMMITTEE_STATUS[data.summary.status] ?? "Unknown"}
                </span>
              </div>
              <div className="progress-summary">
                <span>
                  {
                    data.members.filter(
                      (member, index) => !member.expelled && currentRound.obligations[index],
                    ).length
                  }
                  <span className="text-slate-400"> / {data.summary.activeMemberCount}</span>
                </span>
                <span className="text-sm text-slate-500">obligations covered</span>
              </div>
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{
                    width: `${Math.min(
                      100,
                      (data.members.filter(
                        (member, index) => !member.expelled && currentRound.obligations[index],
                      ).length /
                        Math.max(1, data.summary.activeMemberCount)) *
                        100,
                    )}%`,
                  }}
                />
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-slate-500">
                  Round state:{" "}
                  <strong className="text-slate-800">
                    {ROUND_STATUS[currentRound.status] ?? "Unknown"}
                  </strong>
                </span>
                {currentRound.status === 1 && (
                  <span className="inline-flex items-center gap-1.5 text-slate-500">
                    <Clock3 size={15} />
                    {formatCountdown(currentRound.deadline, now)}
                  </span>
                )}
              </div>
              {currentRound.status === 2 && currentRound.shortfall > 0n && (
                <div className="configuration-note configuration-error mt-5">
                  <CircleAlert size={18} />
                  <p>
                    This round is paused with {formatTokenAmount(currentRound.shortfall)} mUSDC
                    unresolved. Cure and partial-settlement actions are not exposed in this MVP.
                  </p>
                </div>
              )}
            </section>

            <section className="panel action-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Wallet actions</p>
                  <h2 className="section-title">Next step</h2>
                </div>
                <div className="panel-icon">
                  <ArrowDownToLine size={18} />
                </div>
              </div>
              {!wallet.account && (
                <p className="empty-copy">Connect a Fuji wallet to see available actions.</p>
              )}
              {wallet.account && !data.walletIsMember && (
                <p className="empty-copy">
                  This wallet is not a committee member. It may settle a ready round or withdraw a
                  previously credited sponsor refund.
                </p>
              )}
              {wallet.account &&
                data.summary.status === 0 &&
                data.walletIsMember &&
                !accountMember?.deposited && (
                  <div className="action-stack">
                    <p className="action-description">
                      Deposit the exact {formatTokenAmount(data.summary.collateral)} mUSDC
                      collateral before the funding deadline.
                    </p>
                    {data.allowance < data.summary.collateral ? (
                      <ActionButton
                        label={`Approve ${formatTokenAmount(data.summary.collateral)} mUSDC`}
                        icon={Check}
                        disabled={!canTransact}
                        onClick={() => void approve(data.summary.collateral, "Approve collateral")}
                      />
                    ) : (
                      <ActionButton
                        label="Deposit collateral"
                        icon={LockKeyhole}
                        disabled={
                          !canTransact ||
                          data.walletBalance < data.summary.collateral ||
                          now > data.summary.fundingDeadline
                        }
                        onClick={() =>
                          void sendCommitteeAction("depositCollateral", "Deposit collateral")
                        }
                      />
                    )}
                    {data.walletBalance < data.summary.collateral && (
                      <p className="form-error">
                        Insufficient mUSDC balance. Use the test faucet below if available.
                      </p>
                    )}
                  </div>
                )}
              {wallet.account &&
                data.summary.status === 0 &&
                data.walletIsMember &&
                accountMember?.deposited && (
                  <p className="empty-copy">
                    Collateral deposited. The round activates after all members fund their slots.
                  </p>
                )}
              {wallet.account &&
                data.walletIsMember &&
                data.summary.status === Number(FUNDING_STATUS) &&
                now > data.summary.fundingDeadline && (
                  <div className="action-stack">
                    <p className="action-description">
                      The funding deadline has passed. A committee member may cancel this Committee;
                      members must withdraw eligible balances separately.
                    </p>
                    <ActionButton
                      label="Cancel committee"
                      icon={CircleAlert}
                      disabled={!canTransact}
                      variant="secondary"
                      onClick={() => void cancelCommittee()}
                    />
                  </div>
                )}
              {wallet.account &&
                data.summary.status === 1 &&
                data.walletIsMember &&
                !data.walletExpelled &&
                currentRound.status === 1 &&
                !currentRound.obligations[
                  data.members.findIndex(
                    (member) => member.address.toLowerCase() === wallet.account?.toLowerCase(),
                  )
                ] && (
                  <div className="action-stack">
                    <p className="action-description">
                      Contribute exactly {formatTokenAmount(data.summary.contribution)} mUSDC for
                      Round {data.summary.currentRoundIndex + 1}.
                    </p>
                    {data.allowance < data.summary.contribution ? (
                      <ActionButton
                        label={`Approve ${formatTokenAmount(data.summary.contribution)} mUSDC`}
                        icon={Check}
                        disabled={!canTransact}
                        onClick={() =>
                          void approve(data.summary.contribution, "Approve contribution")
                        }
                      />
                    ) : (
                      <ActionButton
                        label="Contribute to this round"
                        icon={CircleDollarSign}
                        disabled={
                          !canTransact ||
                          data.walletBalance < data.summary.contribution ||
                          now > currentRound.deadline
                        }
                        onClick={() =>
                          void sendCommitteeAction("contribute", "Make round contribution")
                        }
                      />
                    )}
                    {data.walletBalance < data.summary.contribution && (
                      <p className="form-error">
                        Insufficient mUSDC balance. Request test tokens below.
                      </p>
                    )}
                  </div>
                )}
              {wallet.account &&
                data.walletIsMember &&
                currentRound.obligations[
                  data.members.findIndex(
                    (member) => member.address.toLowerCase() === wallet.account?.toLowerCase(),
                  )
                ] &&
                data.summary.status === 1 && (
                  <p className="inline-success">
                    <Check size={16} /> Your current-round obligation is covered.
                  </p>
                )}
              {wallet.account &&
                data.summary.status === 1 &&
                currentRoundReady &&
                !(currentRecipient && data.walletClaimable === 0n) && (
                  <div className="mt-4">
                    <ActionButton
                      label="Settle round"
                      icon={ArrowRight}
                      disabled={!canTransact}
                      variant="secondary"
                      onClick={() =>
                        void sendCommitteeAction("settleRound", "Settle current round")
                      }
                    />
                  </div>
                )}
              {wallet.account &&
                data.walletClaimable > 0n &&
                !(data.summary.status === 1 && currentRecipient && currentRoundReady) && (
                  <div className="mt-4">
                    <ActionButton
                      label={`Claim ${formatTokenAmount(data.walletClaimable)} mUSDC`}
                      icon={ArrowUpRight}
                      disabled={!canTransact}
                      variant="secondary"
                      onClick={() => void sendCommitteeAction("claimPayout", "Claim payout")}
                    />
                  </div>
                )}
              {wallet.account &&
                data.summary.status === 1 &&
                currentRecipient &&
                currentRoundReady && (
                  <div className="mt-4">
                    <ActionButton
                      label={`Settle & claim payout${data.walletClaimable > 0n ? ` · ${formatTokenAmount(data.walletClaimable)} mUSDC` : ""}`}
                      icon={ArrowUpRight}
                      disabled={!canTransact}
                      variant="secondary"
                      onClick={() =>
                        void sendCommitteeAction("claimPayout", "Settle round and claim payout")
                      }
                    />
                  </div>
                )}
              {wallet.account && isTerminal && expectedExitBalance > 0n && (
                <div className="mt-4">
                  <ActionButton
                    label={`Withdraw exit balance · ${formatTokenAmount(expectedExitBalance)} mUSDC`}
                    icon={ArrowDownToLine}
                    disabled={!canTransact}
                    variant="secondary"
                    onClick={() =>
                      void sendCommitteeAction("withdrawExitBalances", "Withdraw exit balances")
                    }
                  />
                </div>
              )}
              {wallet.account && data.walletBalance >= 0n && (
                <div className="faucet-row">
                  <p>
                    <span className="font-semibold text-slate-800">Test mUSDC faucet</span>
                    <span className="mt-1 block text-xs text-slate-500">
                      MockUSDC contract only · 1,000 mUSDC per call
                    </span>
                  </p>
                  <button
                    className="button button-small button-secondary"
                    disabled={!canTransact}
                    onClick={() => void faucet()}
                    type="button"
                  >
                    Get tokens
                  </button>
                </div>
              )}
              {wallet.account && data.nativeBalance === 0n && (
                <p className="form-error mt-4">Wallet has no AVAX for Fuji transaction fees.</p>
              )}
              {wallet.account && tokenBalanceLow && data.walletBalance > 0n && (
                <p className="mt-4 text-xs text-slate-500">
                  Balance is lower than the next required amount. The action will remain unavailable
                  until topped up.
                </p>
              )}
            </section>
          </div>

          <section className="metric-grid mt-5">
            <MetricCard
              icon={WalletCards}
              label="Your mUSDC balance"
              value={
                wallet.account ? `${formatTokenAmount(data.walletBalance)} mUSDC` : "Connect wallet"
              }
              detail={
                wallet.account
                  ? `${formatNativeAmount(data.nativeBalance)} AVAX available for gas`
                  : "Wallet balance is not queried"
              }
            />
            <MetricCard
              icon={ShieldCheck}
              label="Your collateral"
              value={
                wallet.account ? `${formatTokenAmount(data.walletLockedCollateral)} mUSDC` : "—"
              }
              detail={
                !wallet.account
                  ? "Connect wallet for your member position"
                  : accountMember?.defaulted
                    ? "Default resolution pending"
                    : accountMember?.expelled
                      ? "Member expelled"
                      : "Currently locked on-chain"
              }
            />
            <MetricCard
              icon={CircleDollarSign}
              label="Your claimable"
              value={wallet.account ? `${formatTokenAmount(data.walletClaimable)} mUSDC` : "—"}
              detail={
                wallet.account
                  ? `${formatTokenAmount(data.walletRefundable)} mUSDC refundable`
                  : "Connect wallet for wallet-specific balances"
              }
            />
          </section>

          <div className="workspace-grid mt-5">
            <section className="panel panel-wide">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Payout order · set at deployment</p>
                  <h2 className="section-title">Round schedule</h2>
                </div>
                <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                  <RefreshCw size={13} /> Live every 15s
                </span>
              </div>
              <div className="schedule-list">
                {data.rounds.map((round, index) => {
                  const recipient = data.members.find(
                    (member) => member.address.toLowerCase() === round.recipient.toLowerCase(),
                  );
                  const isCurrent = index === data.summary.currentRoundIndex;
                  return (
                    <div
                      className={`schedule-row ${isCurrent ? "schedule-current" : ""}`}
                      key={`${index}-${round.recipient}`}
                    >
                      <div className="schedule-index">{String(index + 1).padStart(2, "0")}</div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-slate-900">
                            {shortAddress(round.recipient)}
                          </p>
                          {recipient?.expelled && (
                            <span className="mini-badge mini-error">Expelled</span>
                          )}
                          {isCurrent && <span className="mini-badge mini-success">Current</span>}
                        </div>
                        <p className="mt-1 text-xs text-slate-500">
                          {recipient?.receivedPayout
                            ? "Payout slot completed"
                            : "Scheduled recipient"}
                          {recipient?.defaulted ? " · default unresolved" : ""}
                        </p>
                      </div>
                      <span className={`round-badge round-${round.status}`}>
                        {ROUND_STATUS[round.status] ?? "Unknown"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Member ledger</p>
                  <h2 className="section-title">Committee members</h2>
                </div>
              </div>
              <div className="member-list">
                {data.members.map((member, index) => {
                  const isViewer = member.address.toLowerCase() === wallet.account?.toLowerCase();
                  return (
                    <div className="member-row" key={member.address}>
                      <div className={`member-avatar ${isViewer ? "member-avatar-self" : ""}`}>
                        {index + 1}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="truncate font-mono text-xs font-semibold text-slate-800">
                            {shortAddress(member.address)}
                          </p>
                          {isViewer && <span className="mini-badge mini-success">You</span>}
                        </div>
                        <p className="mt-1 text-xs text-slate-500">
                          {currentRound.obligations[index]
                            ? "Round obligation met"
                            : "Current obligation open"}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="tabular-nums text-xs font-semibold text-slate-800">
                          {formatTokenAmount(member.lockedCollateral)}
                        </p>
                        <p className="mt-1 text-[10px] text-slate-500">collateral</p>
                      </div>
                      <div className="member-flags">
                        {member.defaulted && <span className="mini-badge mini-error">Default</span>}
                        {member.expelled && <span className="mini-badge mini-muted">Expelled</span>}
                        {!member.defaulted && !member.expelled && (
                          <span className="mini-badge mini-neutral">
                            {member.defaultCount.toString()} missed
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="mt-4 text-xs leading-5 text-slate-500">
                Member order matches the immutable payout schedule. Addresses are read from the
                contract; no off-chain aliases are available in this MVP.
              </p>
            </section>
          </div>

          {data.proposal && (
            <section className="panel mt-5">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Default resolution</p>
                  <h2 className="section-title">Voting snapshot · read-only</h2>
                </div>
                <span className="round-badge round-2">No vote controls</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="stat-tile">
                  <span>Eligible voters</span>
                  <strong>{data.proposal.eligibleVoterCount}</strong>
                </div>
                <div className="stat-tile">
                  <span>Yes / no</span>
                  <strong>
                    {data.proposal.yesVotes} / {data.proposal.noVotes}
                  </strong>
                </div>
                <div className="stat-tile">
                  <span>Recipient consent</span>
                  <strong>
                    {data.proposal.recipientVotedYes
                      ? "Yes"
                      : data.proposal.recipientIsEligible
                        ? "Pending"
                        : "Waived in snapshot"}
                  </strong>
                </div>
                <div className="stat-tile">
                  <span>Proposal</span>
                  <strong>
                    {data.proposal.blocked
                      ? "Blocked"
                      : data.proposal.executed
                        ? "Executed"
                        : "Pending"}
                  </strong>
                </div>
              </div>
              {wallet.account && (
                <p className="mt-4 text-sm text-slate-500">
                  Your snapshot status:{" "}
                  <strong className="text-slate-800">
                    {data.proposal.viewerIsEligible
                      ? data.proposal.viewerHasVoted
                        ? data.proposal.viewerSupports
                          ? "Eligible · voted yes"
                          : "Eligible · voted no"
                        : "Eligible · has not voted"
                      : "Not snapshot-eligible"}
                  </strong>
                </p>
              )}
              <p className="mt-3 text-xs leading-5 text-slate-500">
                This dashboard does not submit votes or cures. A defaulted round remains paused
                until its supported on-chain resolution path completes.
              </p>
            </section>
          )}

          <TransactionActivity />
        </>
      )}

      {deployment.configured && !data && !dataQuery.isLoading && !dataQuery.error && (
        <div className="empty-panel mt-6">
          <LoaderCircle className="animate-spin text-emerald-600" size={22} />
          <p className="mt-3 font-semibold text-slate-800">Loading verified Fuji state…</p>
        </div>
      )}
      <footer className="dashboard-footer">
        <span>All displayed balances come from live contract reads.</span>
        <Link
          to="/"
          className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline"
        >
          About Committee.fi <ArrowUpRight size={14} />
        </Link>
      </footer>
    </main>
  );
}
