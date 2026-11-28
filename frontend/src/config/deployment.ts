import { getAddress, isAddress, ZeroAddress } from "ethers";

export interface DeploymentAddresses {
  committeeAddress: string;
  tokenAddress: string;
}

const STORAGE_KEY = "committee-fi.fuji-addresses.v1";

function configuredAddress(value: string | undefined): string {
  if (!value || !isAddress(value) || value.toLowerCase() === ZeroAddress) return "";
  return getAddress(value);
}

export const ENVIRONMENT_ADDRESSES: DeploymentAddresses = {
  committeeAddress: configuredAddress(import.meta.env.VITE_COMMITTEE_ADDRESS),
  tokenAddress: configuredAddress(import.meta.env.VITE_MOCK_USDC_ADDRESS),
};

function validAddresses(value: unknown): DeploymentAddresses | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.committeeAddress !== "string" || typeof record.tokenAddress !== "string") {
    return undefined;
  }
  const committeeAddress = configuredAddress(record.committeeAddress);
  const tokenAddress = configuredAddress(record.tokenAddress);
  if (!committeeAddress || !tokenAddress) return undefined;
  return { committeeAddress, tokenAddress };
}

export function loadDeploymentAddresses(): DeploymentAddresses {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const addresses = validAddresses(JSON.parse(stored) as unknown);
      if (addresses) return addresses;
    }
  } catch {
    // Ignore unavailable or malformed browser storage and use build-time configuration.
  }
  return ENVIRONMENT_ADDRESSES;
}

export function saveDeploymentAddresses(addresses: DeploymentAddresses): void {
  const committeeAddress = configuredAddress(addresses.committeeAddress);
  const tokenAddress = configuredAddress(addresses.tokenAddress);
  if (!committeeAddress || !tokenAddress) {
    throw new Error("Enter valid, non-zero Fuji contract addresses.");
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ committeeAddress, tokenAddress }));
}

export function resetDeploymentAddresses(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function isDeploymentConfigured(addresses: DeploymentAddresses): boolean {
  return Boolean(addresses.committeeAddress && addresses.tokenAddress);
}
