import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Contract } from "ethers";
import { ethers } from "hardhat";

const FUJI_CHAIN_ID = 43113n;
const TOKEN_ADDRESS = "0xAD17641da8907976e518c9FcA482373716dDe334";
const TOKEN_DECIMALS = 6;
const MIN_DURATION_SECONDS = 60;
const MAX_DURATION_SECONDS = 365 * 24 * 60 * 60;
const CONFIRMATION_PHRASE = "DEPLOY COMMITTEE TO FUJI";

const tokenMetadataAbi = [
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
];

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}.`);
  }
  return value;
}

function readPrivateKey(): void {
  const privateKey = requiredEnv("DEPLOYER_PRIVATE_KEY");
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error("DEPLOYER_PRIVATE_KEY must be a 32-byte 0x-prefixed hex value.");
  }
}

function readAddress(name: string, value: string): string {
  if (!ethers.isAddress(value)) {
    throw new Error(`${name} must be a valid Ethereum address.`);
  }
  const address = ethers.getAddress(value);
  if (address === ethers.ZeroAddress) {
    throw new Error(`${name} must not be the zero address.`);
  }
  return address;
}

function readAddressList(name: string): string[] {
  const values = requiredEnv(name)
    .split(",")
    .map((value) => value.trim());
  if (values.some((value) => value.length === 0)) {
    throw new Error(`${name} must be a comma-separated list of addresses.`);
  }
  return values.map((value) => readAddress(name, value));
}

function readUsdcAmount(name: string): bigint {
  const value = requiredEnv(name);
  try {
    const amount = ethers.parseUnits(value, TOKEN_DECIMALS);
    if (amount <= 0n) {
      throw new Error();
    }
    return amount;
  } catch {
    throw new Error(`${name} must be a positive decimal amount with up to 6 decimals.`);
  }
}

function readDuration(name: string): bigint {
  const value = requiredEnv(name);
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be an integer number of seconds.`);
  }

  const seconds = Number(value);
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < MIN_DURATION_SECONDS ||
    seconds > MAX_DURATION_SECONDS
  ) {
    throw new Error(
      `${name} must be between ${MIN_DURATION_SECONDS} and ${MAX_DURATION_SECONDS} seconds.`,
    );
  }
  return BigInt(seconds);
}

function readBigInt(value: unknown, label: string): bigint {
  if (typeof value !== "bigint" && typeof value !== "number" && typeof value !== "string") {
    throw new Error(`The deployed Committee returned an invalid ${label}.`);
  }
  return BigInt(value);
}

function readAddressArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`The deployed Committee returned an invalid ${label}.`);
  }
  return value.map((entry) => {
    if (typeof entry !== "string" || !ethers.isAddress(entry)) {
      throw new Error(`The deployed Committee returned an invalid ${label}.`);
    }
    return ethers.getAddress(entry);
  });
}

function readTuple(value: unknown, minLength: number, label: string): unknown[] {
  if (!Array.isArray(value) || value.length < minLength) {
    throw new Error(`The deployed Committee returned an invalid ${label}.`);
  }
  return value;
}

function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function sameAddressSet(left: string[], right: string[]): boolean {
  const normalize = (addresses: string[]) =>
    addresses.map((address) => address.toLowerCase()).sort();
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return "Unexpected deployment error.";
  }

  return error.message
    .replace(/\b(?:0x)?[0-9a-fA-F]{64}\b/g, "[redacted]")
    .replace(/https?:\/\/[^\s]+/g, (value) => {
      try {
        const url = new URL(value);
        return `${url.protocol}//${url.host}/[redacted]`;
      } catch {
        return "[redacted endpoint]";
      }
    });
}

async function assertFujiNetwork(): Promise<void> {
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== FUJI_CHAIN_ID) {
    throw new Error(`Refusing deployment: expected Fuji chain ID 43113, got ${network.chainId}.`);
  }
}

async function assertExistingToken(): Promise<void> {
  const code = await ethers.provider.getCode(TOKEN_ADDRESS);
  if (code === "0x" || code === "0x0") {
    throw new Error("The configured MockUSDC address has no deployed bytecode on Fuji.");
  }

  const token = new Contract(TOKEN_ADDRESS, tokenMetadataAbi, ethers.provider);
  const [symbol, decimals] = await Promise.all([
    token.getFunction("symbol")(),
    token.getFunction("decimals")(),
  ]);
  if (symbol !== "mUSDC") {
    throw new Error("The configured Fuji token symbol is not mUSDC.");
  }
  if (readBigInt(decimals, "token decimals") !== BigInt(TOKEN_DECIMALS)) {
    throw new Error("The configured Fuji token does not have 6 decimals.");
  }
}

async function confirmDeployment(): Promise<void> {
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error("Deployment requires an interactive terminal for explicit confirmation.");
  }

  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await prompt.question(`Type "${CONFIRMATION_PHRASE}" to broadcast: `);
    if (answer !== CONFIRMATION_PHRASE) {
      throw new Error("Deployment cancelled; no transaction was sent.");
    }
  } finally {
    prompt.close();
  }
}

async function main(): Promise<void> {
  readPrivateKey();
  const members = readAddressList("FUJI_COMMITTEE_MEMBERS");
  const payoutOrder = readAddressList("FUJI_PAYOUT_ORDER");
  const creator = readAddress("FUJI_COMMITTEE_CREATOR", requiredEnv("FUJI_COMMITTEE_CREATOR"));
  const contributionAmount = readUsdcAmount("FUJI_CONTRIBUTION_USDC");
  const collateralAmount = readUsdcAmount("FUJI_COLLATERAL_USDC");
  const fundingDuration = readDuration("FUJI_FUNDING_DURATION_SECONDS");
  const roundDuration = readDuration("FUJI_ROUND_DURATION_SECONDS");
  const resolutionDuration = readDuration("FUJI_RESOLUTION_DURATION_SECONDS");

  if (members.length < 3 || members.length > 5) {
    throw new Error("FUJI_COMMITTEE_MEMBERS must contain 3 to 5 addresses.");
  }
  const memberSet = new Set(members.map((member) => member.toLowerCase()));
  if (memberSet.size !== members.length) {
    throw new Error("Committee members must be distinct.");
  }
  if (!memberSet.has(creator.toLowerCase())) {
    throw new Error("FUJI_COMMITTEE_CREATOR must be included in FUJI_COMMITTEE_MEMBERS.");
  }

  const payoutSet = new Set(payoutOrder.map((member) => member.toLowerCase()));
  if (
    payoutOrder.length !== members.length ||
    payoutSet.size !== members.length ||
    payoutOrder.some((member) => !memberSet.has(member.toLowerCase()))
  ) {
    throw new Error("FUJI_PAYOUT_ORDER must be an exact permutation of FUJI_COMMITTEE_MEMBERS.");
  }
  if (
    collateralAmount < contributionAmount ||
    collateralAmount > BigInt(members.length - 1) * contributionAmount
  ) {
    throw new Error("Collateral must be between one and (members - 1) contributions.");
  }

  await assertFujiNetwork();
  await assertExistingToken();

  const [deployer] = await ethers.getSigners();
  if (!deployer) {
    throw new Error("No deployer account is configured; check DEPLOYER_PRIVATE_KEY.");
  }
  const deployerAddress = ethers.getAddress(await deployer.getAddress());

  console.info(
    JSON.stringify(
      {
        network: "Avalanche Fuji",
        chainId: Number(FUJI_CHAIN_ID),
        constructorInputs: {
          token: TOKEN_ADDRESS,
          creator,
          members,
          payoutOrder,
          contributionAmount: {
            mUSDC: ethers.formatUnits(contributionAmount, TOKEN_DECIMALS),
            baseUnits: contributionAmount.toString(),
          },
          collateralAmount: {
            mUSDC: ethers.formatUnits(collateralAmount, TOKEN_DECIMALS),
            baseUnits: collateralAmount.toString(),
          },
          fundingDurationSeconds: fundingDuration.toString(),
          roundDurationSeconds: roundDuration.toString(),
          resolutionDurationSeconds: resolutionDuration.toString(),
        },
      },
      null,
      2,
    ),
  );

  await confirmDeployment();

  await assertFujiNetwork();
  await assertExistingToken();

  const committeeFactory = await ethers.getContractFactory("Committee");
  const committee = await committeeFactory.deploy(
    TOKEN_ADDRESS,
    creator,
    members,
    payoutOrder,
    contributionAmount,
    collateralAmount,
    fundingDuration,
    roundDuration,
    resolutionDuration,
  );
  const deploymentTransaction = committee.deploymentTransaction();
  if (!deploymentTransaction) {
    throw new Error("Hardhat did not return the Committee deployment transaction.");
  }

  const receipt = await deploymentTransaction.wait(1);
  if (!receipt || receipt.status !== 1) {
    throw new Error("The Committee deployment transaction was not confirmed successfully.");
  }
  await committee.waitForDeployment();

  const committeeAddress = ethers.getAddress(await committee.getAddress());

  const record = {
    network: "avalanche-fuji",
    chainId: Number(FUJI_CHAIN_ID),
    deployerAddress,
    tokenAddress: TOKEN_ADDRESS,
    committeeAddress,
    transactionHash: deploymentTransaction.hash,
    blockNumber: receipt.blockNumber,
    constructorInputs: {
      creator,
      members,
      payoutOrder,
      contributionAmountBaseUnits: contributionAmount.toString(),
      collateralAmountBaseUnits: collateralAmount.toString(),
      fundingDurationSeconds: fundingDuration.toString(),
      roundDurationSeconds: roundDuration.toString(),
      resolutionDurationSeconds: resolutionDuration.toString(),
    },
  };
  const deploymentsDirectory = resolve(__dirname, "../deployments");
  const recordPath = resolve(
    deploymentsDirectory,
    `fuji-committee-${committeeAddress.toLowerCase()}.json`,
  );
  console.info(`Committee deployed and confirmed at ${committeeAddress}.`);
  console.info(`Deployment transaction: ${deploymentTransaction.hash}`);
  await mkdir(deploymentsDirectory, { recursive: true });
  await writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });

  console.info(`Separate deployment record: ${recordPath}`);

  try {
    const deployedCode = await ethers.provider.getCode(committeeAddress);
    if (deployedCode === "0x" || deployedCode === "0x0") {
      throw new Error("No deployed bytecode was found at the confirmed Committee address.");
    }

    const deployed = await ethers.getContractAt("Committee", committeeAddress);
    const [
      rawToken,
      rawCreator,
      rawContribution,
      rawCollateral,
      rawMemberCount,
      rawFundingStartedAt,
      rawFundingDeadline,
      rawRoundDuration,
      rawResolutionDuration,
      rawStatus,
      rawSummary,
      rawMemberState,
    ]: unknown[] = await Promise.all([
      deployed.getFunction("token")(),
      deployed.getFunction("creator")(),
      deployed.getFunction("contributionAmount")(),
      deployed.getFunction("collateralAmount")(),
      deployed.getFunction("memberCount")(),
      deployed.getFunction("fundingStartedAt")(),
      deployed.getFunction("fundingDeadline")(),
      deployed.getFunction("roundDuration")(),
      deployed.getFunction("resolutionDuration")(),
      deployed.getFunction("status")(),
      deployed.getFunction("getCommitteeSummary")(),
      deployed.getFunction("getAllMembersState")(),
    ]);

    const returnedToken = readAddress("token", String(rawToken));
    const returnedCreator = readAddress("creator", String(rawCreator));
    const returnedContribution = readBigInt(rawContribution, "contribution amount");
    const returnedCollateral = readBigInt(rawCollateral, "collateral amount");
    const returnedMemberCount = readBigInt(rawMemberCount, "member count");
    const returnedFundingStartedAt = readBigInt(rawFundingStartedAt, "funding start");
    const returnedFundingDeadline = readBigInt(rawFundingDeadline, "funding deadline");
    const returnedRoundDuration = readBigInt(rawRoundDuration, "round duration");
    const returnedResolutionDuration = readBigInt(rawResolutionDuration, "resolution duration");
    const returnedStatus = readBigInt(rawStatus, "status");

    const summary = readTuple(rawSummary, 12, "committee summary");
    const returnedPayoutOrder = readAddressArray(summary[11], "payout order");
    const memberState = readTuple(rawMemberState, 1, "member state");
    const returnedMembers = readAddressArray(memberState[0], "members");

    const mismatches: string[] = [];
    if (!sameAddress(returnedToken, TOKEN_ADDRESS)) mismatches.push("token address");
    if (!sameAddress(returnedCreator, creator)) mismatches.push("creator");
    if (returnedContribution !== contributionAmount) mismatches.push("contribution amount");
    if (returnedCollateral !== collateralAmount) mismatches.push("collateral amount");
    if (returnedMemberCount !== BigInt(members.length)) mismatches.push("member count");
    if (returnedFundingDeadline - returnedFundingStartedAt !== fundingDuration) {
      mismatches.push("funding duration");
    }
    if (returnedRoundDuration !== roundDuration) mismatches.push("round duration");
    if (returnedResolutionDuration !== resolutionDuration) mismatches.push("resolution duration");
    if (returnedStatus !== 0n) mismatches.push("initial status");
    if (!sameAddressSet(returnedMembers, members)) mismatches.push("members");
    if (
      returnedPayoutOrder.length !== payoutOrder.length ||
      returnedPayoutOrder.some((member, index) => !sameAddress(member, payoutOrder[index]))
    ) {
      mismatches.push("payout order");
    }

    if (mismatches.length > 0) {
      throw new Error(`Deployment read-back mismatch: ${mismatches.join(", ")}.`);
    }

    console.info(
      JSON.stringify(
        {
          readBack: {
            committeeAddress,
            tokenAddress: returnedToken,
            creator: returnedCreator,
            members: returnedMembers,
            payoutOrder: returnedPayoutOrder,
            contributionAmount: `${ethers.formatUnits(returnedContribution, TOKEN_DECIMALS)} mUSDC`,
            collateralAmount: `${ethers.formatUnits(returnedCollateral, TOKEN_DECIMALS)} mUSDC`,
            fundingDeadline: returnedFundingDeadline.toString(),
            roundDurationSeconds: returnedRoundDuration.toString(),
            resolutionDurationSeconds: returnedResolutionDuration.toString(),
            initialStatus: "FUNDING",
          },
        },
        null,
        2,
      ),
    );
  } catch (error) {
    throw new Error(
      `Committee deployment was confirmed and recorded at ${committeeAddress}, but read-back verification failed: ${safeErrorMessage(
        error,
      )}`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(safeErrorMessage(error));
  process.exitCode = 1;
});
