/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FUJI_RPC_URL?: string;
  readonly VITE_COMMITTEE_ADDRESS?: string;
  readonly VITE_MOCK_USDC_ADDRESS?: string;
  readonly VITE_EXPLORER_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
