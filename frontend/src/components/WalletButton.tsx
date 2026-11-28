import { useState } from "react";
import { useTransactions, useWallet } from "../app/providers";
import { FUJI_CHAIN_ID } from "../config/network";
import { shortAddress } from "../lib/formatters";

export function WalletButton() {
  const wallet = useWallet();
  const { notify } = useTransactions();
  const [working, setWorking] = useState(false);

  async function connect() {
    setWorking(true);
    try {
      await wallet.connect();
    } catch (error) {
      notify(
        "error",
        "Wallet connection failed",
        error instanceof Error ? error.message : "The wallet request could not be completed.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function switchNetwork() {
    setWorking(true);
    try {
      await wallet.switchToFuji();
    } catch (error) {
      notify(
        "error",
        "Network switch failed",
        error instanceof Error ? error.message : "Switch to Avalanche Fuji in your wallet.",
      );
    } finally {
      setWorking(false);
    }
  }

  if (!wallet.account) {
    return (
      <button className="button button-dark" onClick={connect} disabled={working}>
        {working ? "Connecting…" : "Connect wallet"}
      </button>
    );
  }

  if (wallet.chainId !== FUJI_CHAIN_ID) {
    return (
      <button className="button button-warning" onClick={switchNetwork} disabled={working}>
        {working ? "Switching…" : "Switch to Fuji"}
      </button>
    );
  }

  return (
    <div className="wallet-chip">
      <span className="online-dot" />
      <span className="font-mono text-sm">{shortAddress(wallet.account)}</span>
      <button
        className="wallet-disconnect"
        onClick={wallet.disconnect}
        aria-label="Disconnect wallet"
      >
        Disconnect
      </button>
    </div>
  );
}
