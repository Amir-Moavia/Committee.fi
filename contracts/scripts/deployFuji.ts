import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ethers } from "hardhat";

const MIN_DURATION = 60;
const MAX_DURATION = 365 * 24 * 60 * 60;
const TOKEN_DECIMALS = 6;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function readAddresses(name: string): string[] {
  const values = requiredEnv(name)
    .split(",")
    .map((value) => value.trim());
  if (values.some((value) => value.length === 0)) {
    throw new Error(`${name} must be a comma-separated list of addresses.`);
  }
  return values.map((value) => ethers.getAddress(value));
}

function readDuration(name: string): bigint {
  const value = requiredEnv(name);
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be an integer number of seconds.`);
  }

  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds < MIN_DURATION || seconds > MAX_DURATION) {
    throw new Error(`${name} must be between ${MIN_DURATION} and ${MAX_DURATION} seconds.`);
  }
  return BigInt(seconds);
}

function readUsdcAmount(name: string): bigint {
  try {
    const amount = ethers.parseUnits(requiredEnv(name), TOKEN_DECIMALS);
    if (amount < 0n) {
      throw new Error();
    }
    return amount;
  } catch {
    throw new Error(`${name} must be a non-negative decimal amount with up to 6 decimals.`);
  }
}

async function main(): Promise<void> {
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== 43113n) {
    throw new Error(`Refusing deployment: expected Fuji chain ID 43113, got ${network.chainId}.`);
  }

  const [deployer] = await ethers.getSigners();
  if (!deployer) {
    throw new Error(
      "No deployer account is configured. Check DEPLOYER_PRIVATE_KEY in contracts/.env.",
    );
  }

  const members = readAddresses("FUJI_COMMITTEE_MEMBERS");
  const payoutOrder = readAddresses("FUJI_PAYOUT_ORDER");
  const creator = ethers.getAddress(requiredEnv("FUJI_COMMITTEE_CREATOR"));

  if (members.length < 3 || members.length > 5) {
    throw new Error("FUJI_COMMITTEE_MEMBERS must contain 3 to 5 addresses.");
  }

  const memberSet = new Set(members.map((member) => member.toLowerCase()));
  if (memberSet.size !== members.length || members.includes(ethers.ZeroAddress)) {
    throw new Error("Committee members must be distinct, non-zero addresses.");
  }
  if (!memberSet.has(creator.toLowerCase())) {
    throw new Error("FUJI_COMMITTEE_CREATOR must be included in FUJI_COMMITTEE_MEMBERS.");
  }

  const payoutSet = new Set(payoutOrder.map((member) => member.toLowerCase()));
  if (
    payoutOrder.length !== members.length ||
    payoutSet.size !== payoutOrder.length ||
    payoutOrder.some((member) => !memberSet.has(member.toLowerCase()))
  ) {
    throw new Error("FUJI_PAYOUT_ORDER must be an exact permutation of FUJI_COMMITTEE_MEMBERS.");
  }

  const contributionAmount = readUsdcAmount("FUJI_CONTRIBUTION_USDC");
  const collateralAmount = readUsdcAmount("FUJI_COLLATERAL_USDC");
  if (
    contributionAmount === 0n ||
    collateralAmount < contributionAmount ||
    collateralAmount > BigInt(members.length - 1) * contributionAmount
  ) {
    throw new Error(
      "Collateral must be at least one contribution and at most (members - 1) contributions.",
    );
  }

  const fundingDuration = readDuration("FUJI_FUNDING_DURATION_SECONDS");
  const roundDuration = readDuration("FUJI_ROUND_DURATION_SECONDS");
  const resolutionDuration = readDuration("FUJI_RESOLUTION_DURATION_SECONDS");

  const deployerAddress = await deployer.getAddress();
  console.info(`Deploying from ${deployerAddress} to Avalanche Fuji...`);

  const tokenFactory = await ethers.getContractFactory("MockUSDC");
  const token = await tokenFactory.deploy();
  await token.waitForDeployment();
  const tokenAddress = await token.getAddress();

  const committeeFactory = await ethers.getContractFactory("Committee");
  const committee = await committeeFactory.deploy(
    tokenAddress,
    creator,
    members,
    payoutOrder,
    contributionAmount,
    collateralAmount,
    fundingDuration,
    roundDuration,
    resolutionDuration,
  );
  await committee.waitForDeployment();

  const deployment = {
    network: "avalanche-fuji",
    chainId: Number(network.chainId),
    deployerAddress,
    mockUsdcAddress: tokenAddress,
    committeeAddress: await committee.getAddress(),
  };

  console.info(JSON.stringify(deployment, null, 2));
  const deploymentsDirectory = resolve(__dirname, "../deployments");
  await mkdir(deploymentsDirectory, { recursive: true });
  await writeFile(
    resolve(deploymentsDirectory, "fuji.json"),
    `${JSON.stringify(deployment, null, 2)}\n`,
    "utf8",
  );
  console.info("Updated contracts/deployments/fuji.json.");
  console.info("Each run deploys a new MockUSDC token and a new Committee.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
