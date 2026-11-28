import { BrowserProvider, getAddress, type JsonRpcSigner, type TransactionResponse } from "ethers";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import {
  ENVIRONMENT_ADDRESSES,
  isDeploymentConfigured,
  loadDeploymentAddresses,
  resetDeploymentAddresses,
  saveDeploymentAddresses,
  type DeploymentAddresses,
} from "../config/deployment";
import { FUJI_CHAIN_HEX, FUJI_CHAIN_PARAMETERS, FUJI_CHAIN_ID } from "../config/network";
import { injectedEthereum, type InjectedEthereum } from "../lib/wallet/injected";
import { explainError } from "../lib/errors";

interface WalletState {
  account: string | null;
  chainId: number | null;
  provider: BrowserProvider | null;
  available: boolean;
  connect: () => Promise<void>;
  disconnect: () => void;
  switchToFuji: () => Promise<BrowserProvider>;
}

interface DeploymentState {
  addresses: DeploymentAddresses;
  configured: boolean;
  save: (addresses: DeploymentAddresses) => void;
  reset: () => void;
}

export type NoticeKind = "signing" | "pending" | "success" | "error";

export interface TransactionNotice {
  id: number;
  label: string;
  kind: NoticeKind;
  detail: string;
  hash?: string;
}

interface TransactionState {
  notices: TransactionNotice[];
  busy: boolean;
  notify: (kind: "success" | "error", label: string, detail: string) => void;
  dismiss: (id: number) => void;
  execute: (
    label: string,
    action: (signer: JsonRpcSigner) => Promise<TransactionResponse>,
    afterConfirmed?: () => Promise<unknown>,
  ) => Promise<void>;
}

const WalletContext = createContext<WalletState | null>(null);
const DeploymentContext = createContext<DeploymentState | null>(null);
const TransactionContext = createContext<TransactionState | null>(null);

function chainNumber(value: string): number {
  return Number(BigInt(value));
}

export function WalletProvider({ children }: PropsWithChildren) {
  const [injected, setInjected] = useState<InjectedEthereum | null>(null);
  const [provider, setProvider] = useState<BrowserProvider | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);

  useEffect(() => {
    const ethereum = injectedEthereum();
    if (!ethereum) return;
    const browserProvider = new BrowserProvider(ethereum);
    setInjected(ethereum);
    setProvider(browserProvider);

    const updateAccounts = (accounts: string[]) => {
      setAccount(accounts[0] ? getAddress(accounts[0]) : null);
    };
    const updateChain = (chain: string) => setChainId(chainNumber(chain));
    ethereum.on("accountsChanged", updateAccounts);
    ethereum.on("chainChanged", updateChain);

    void Promise.all([
      ethereum.request({ method: "eth_accounts" }),
      ethereum.request({ method: "eth_chainId" }),
    ])
      .then(([accounts, chain]) => {
        if (Array.isArray(accounts))
          updateAccounts(accounts.filter((entry) => typeof entry === "string"));
        if (typeof chain === "string") updateChain(chain);
      })
      .catch(() => {
        setAccount(null);
        setChainId(null);
      });

    return () => {
      ethereum.removeListener("accountsChanged", updateAccounts);
      ethereum.removeListener("chainChanged", updateChain);
    };
  }, []);

  const connect = useCallback(async () => {
    const ethereum = injected ?? injectedEthereum();
    if (!ethereum)
      throw new Error(
        "No browser wallet was detected. Install Core Wallet or another EIP-1193 wallet.",
      );
    const browserProvider = new BrowserProvider(ethereum);
    const accounts: unknown = await ethereum.request({ method: "eth_requestAccounts" });
    const chain: unknown = await ethereum.request({ method: "eth_chainId" });
    if (!Array.isArray(accounts) || typeof accounts[0] !== "string") {
      throw new Error("The wallet did not return an account.");
    }
    if (typeof chain !== "string") throw new Error("The wallet did not return a network ID.");
    setInjected(ethereum);
    setProvider(browserProvider);
    setAccount(getAddress(accounts[0]));
    setChainId(chainNumber(chain));
  }, [injected]);

  const disconnect = useCallback(() => setAccount(null), []);

  const switchToFuji = useCallback(async () => {
    const ethereum = injected ?? injectedEthereum();
    if (!ethereum) throw new Error("No browser wallet was detected.");
    try {
      await ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: FUJI_CHAIN_HEX }],
      });
    } catch (error) {
      const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
      if (record.code !== 4902) throw error;
      await ethereum.request({
        method: "wallet_addEthereumChain",
        params: [FUJI_CHAIN_PARAMETERS],
      });
    }

    const browserProvider = new BrowserProvider(ethereum);
    setInjected(ethereum);
    setProvider(browserProvider);
    setChainId(FUJI_CHAIN_ID);
    return browserProvider;
  }, [injected]);

  const value = useMemo(
    () => ({
      account,
      chainId,
      provider,
      available: Boolean(injected ?? injectedEthereum()),
      connect,
      disconnect,
      switchToFuji,
    }),
    [account, chainId, provider, injected, connect, disconnect, switchToFuji],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function DeploymentProvider({ children }: PropsWithChildren) {
  const [addresses, setAddresses] = useState<DeploymentAddresses>(loadDeploymentAddresses);
  const save = useCallback((next: DeploymentAddresses) => {
    saveDeploymentAddresses(next);
    setAddresses({
      committeeAddress: getAddress(next.committeeAddress),
      tokenAddress: getAddress(next.tokenAddress),
    });
  }, []);
  const reset = useCallback(() => {
    resetDeploymentAddresses();
    setAddresses(ENVIRONMENT_ADDRESSES);
  }, []);
  const value = useMemo(
    () => ({ addresses, configured: isDeploymentConfigured(addresses), save, reset }),
    [addresses, save, reset],
  );
  return <DeploymentContext.Provider value={value}>{children}</DeploymentContext.Provider>;
}

export function TransactionProvider({ children }: PropsWithChildren) {
  const wallet = useWallet();
  const [notices, setNotices] = useState<TransactionNotice[]>([]);
  const sequence = useRef(0);
  const [busy, setBusy] = useState(false);

  const addNotice = useCallback((notice: TransactionNotice) => {
    setNotices((current) => [notice, ...current].slice(0, 5));
  }, []);
  const updateNotice = useCallback((id: number, patch: Partial<TransactionNotice>) => {
    setNotices((current) =>
      current.map((notice) => (notice.id === id ? { ...notice, ...patch } : notice)),
    );
  }, []);
  const notify = useCallback(
    (kind: "success" | "error", label: string, detail: string) => {
      sequence.current += 1;
      addNotice({ id: sequence.current, label, detail, kind });
    },
    [addNotice],
  );
  const dismiss = useCallback((id: number) => {
    setNotices((current) => current.filter((notice) => notice.id !== id));
  }, []);

  const execute = useCallback(
    async (
      label: string,
      action: (signer: JsonRpcSigner) => Promise<TransactionResponse>,
      afterConfirmed?: () => Promise<unknown>,
    ) => {
      sequence.current += 1;
      const id = sequence.current;
      addNotice({ id, label, detail: "Waiting for wallet confirmation…", kind: "signing" });
      setBusy(true);

      try {
        let browserProvider = wallet.provider;
        if (!wallet.account) throw new Error("Connect a wallet before sending a transaction.");
        if (wallet.chainId !== FUJI_CHAIN_ID) browserProvider = await wallet.switchToFuji();
        if (!browserProvider) throw new Error("The wallet provider is unavailable.");

        const signer = await browserProvider.getSigner();
        const transaction = await action(signer);
        updateNotice(id, {
          kind: "pending",
          detail: "Broadcast to Avalanche Fuji. Waiting for confirmation…",
          hash: transaction.hash,
        });
        const receipt = await transaction.wait(1);
        if (!receipt || receipt.status !== 1) {
          throw new Error("The transaction was not confirmed successfully.");
        }
        updateNotice(id, {
          kind: "success",
          detail: "Confirmed on Avalanche Fuji.",
          hash: transaction.hash,
        });
        if (afterConfirmed) {
          try {
            await afterConfirmed();
          } catch (error) {
            notify(
              "error",
              "Refresh needed",
              `Transaction confirmed, but fresh contract data could not be loaded: ${explainError(error)}`,
            );
          }
        }
      } catch (error) {
        updateNotice(id, { kind: "error", detail: explainError(error) });
      } finally {
        setBusy(false);
      }
    },
    [wallet, addNotice, updateNotice, notify],
  );

  const value = useMemo(
    () => ({ notices, busy, notify, dismiss, execute }),
    [notices, busy, notify, dismiss, execute],
  );
  return <TransactionContext.Provider value={value}>{children}</TransactionContext.Provider>;
}

export function useWallet(): WalletState {
  const context = useContext(WalletContext);
  if (!context) throw new Error("useWallet must be used within WalletProvider.");
  return context;
}

export function useDeployment(): DeploymentState {
  const context = useContext(DeploymentContext);
  if (!context) throw new Error("useDeployment must be used within DeploymentProvider.");
  return context;
}

export function useTransactions(): TransactionState {
  const context = useContext(TransactionContext);
  if (!context) throw new Error("useTransactions must be used within TransactionProvider.");
  return context;
}

export function ToastShelf() {
  const { notices, dismiss } = useTransactions();
  return (
    <aside className="toast-shelf" aria-live="polite" aria-label="Transaction updates">
      {notices.map((notice) => (
        <article className={`toast toast-${notice.kind}`} key={notice.id}>
          <div className="toast-mark" aria-hidden="true">
            {notice.kind === "success" ? "✓" : notice.kind === "error" ? "!" : "…"}
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{notice.label}</p>
            <p className="mt-1 text-sm text-slate-500">{notice.detail}</p>
            {notice.hash && (
              <a
                className="mt-2 inline-flex text-xs font-semibold text-emerald-700 hover:underline"
                href={`${import.meta.env.VITE_EXPLORER_BASE_URL?.trim() || "https://testnet.snowtrace.io"}/tx/${notice.hash}`}
                target="_blank"
                rel="noreferrer"
              >
                View transaction ↗
              </a>
            )}
          </div>
          <button
            className="toast-close"
            onClick={() => dismiss(notice.id)}
            aria-label={`Dismiss ${notice.label} notification`}
          >
            ×
          </button>
        </article>
      ))}
    </aside>
  );
}
