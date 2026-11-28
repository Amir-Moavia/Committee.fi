export const FUJI_CHAIN_ID = 43113;
export const FUJI_CHAIN_HEX = "0xa869";
export const FUJI_RPC_URL =
  import.meta.env.VITE_FUJI_RPC_URL?.trim() || "https://api.avax-test.network/ext/bc/C/rpc";
export const FUJI_EXPLORER_URL =
  import.meta.env.VITE_EXPLORER_BASE_URL?.trim() || "https://testnet.snowtrace.io";

export const FUJI_CHAIN_PARAMETERS = {
  chainId: FUJI_CHAIN_HEX,
  chainName: "Avalanche Fuji C-Chain",
  nativeCurrency: {
    name: "AVAX",
    symbol: "AVAX",
    decimals: 18,
  },
  rpcUrls: [FUJI_RPC_URL],
  blockExplorerUrls: [FUJI_EXPLORER_URL],
};
