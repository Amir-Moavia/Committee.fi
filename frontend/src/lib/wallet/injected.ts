import type { Eip1193Provider } from "ethers";

export interface InjectedEthereum extends Eip1193Provider {
  on(event: "accountsChanged", listener: (accounts: string[]) => void): void;
  on(event: "chainChanged", listener: (chainId: string) => void): void;
  removeListener(event: "accountsChanged", listener: (accounts: string[]) => void): void;
  removeListener(event: "chainChanged", listener: (chainId: string) => void): void;
}

declare global {
  interface Window {
    ethereum?: InjectedEthereum;
  }
}

export function injectedEthereum(): InjectedEthereum | undefined {
  return typeof window === "undefined" ? undefined : window.ethereum;
}
