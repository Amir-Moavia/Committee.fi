import { Contract, JsonRpcProvider, getAddress } from "ethers";
import { useQuery } from "@tanstack/react-query";
import { COMMITTEE_ABI, MOCK_USDC_ABI } from "../config/abis";
import { FUJI_CHAIN_ID, FUJI_RPC_URL } from "../config/network";
import type { DeploymentAddresses } from "../config/deployment";

export interface CommitteeSummary {
  status: number;
  contribution: bigint;
  collateral: bigint;
  memberCount: number;
  activeMemberCount: number;
  currentRoundIndex: number;
  fundingStart: bigint;
  fundingDeadline: bigint;
  roundDuration: bigint;
  resolutionDuration: bigint;
  proposalId: bigint;
  payoutOrder: string[];
}

export interface CommitteeMember {
  address: string;
  lockedCollateral: bigint;
  claimablePayout: bigint;
  refundableBalance: bigint;
  defaultCount: bigint;
  defaulted: boolean;
  expelled: boolean;
  receivedPayout: boolean;
  deposited: boolean;
}

export interface RoundInfo {
  status: number;
  recipient: string;
  deadline: bigint;
  resolutionDeadline: bigint;
  pot: bigint;
  shortfall: bigint;
  payoutExecuted: boolean;
  settledMemberCount: number;
  obligations: boolean[];
  memberShortfalls: bigint[];
}

export interface ProposalInfo {
  roundIndex: number;
  eligibleVoterCount: number;
  yesVotes: number;
  noVotes: number;
  recipient: string;
  recipientIsEligible: boolean;
  recipientVotedYes: boolean;
  curedRecipientConfirmed: boolean;
  blocked: boolean;
  executed: boolean;
  deadline: bigint;
  viewerIsEligible?: boolean;
  viewerHasVoted?: boolean;
  viewerSupports?: boolean;
}

export interface CommitteeData {
  summary: CommitteeSummary;
  members: CommitteeMember[];
  rounds: RoundInfo[];
  proposal: ProposalInfo | null;
  blockTimestamp: bigint;
  walletIsMember: boolean;
  walletDefaulted: boolean;
  walletExpelled: boolean;
  walletBalance: bigint;
  nativeBalance: bigint;
  allowance: bigint;
  walletLockedCollateral: bigint;
  walletClaimable: bigint;
  walletRefundable: bigint;
}

const readProvider = new JsonRpcProvider(FUJI_RPC_URL, FUJI_CHAIN_ID, {
  staticNetwork: true,
});

function tuple(value: unknown, length: number, label: string): unknown[] {
  if (!Array.isArray(value) || value.length < length) {
    throw new Error(`The deployed contract returned an invalid ${label} response.`);
  }
  return value;
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value))
    throw new Error(`The deployed contract returned an invalid ${label} array.`);
  return value;
}

function amount(value: unknown): bigint {
  if (typeof value !== "bigint" && typeof value !== "number" && typeof value !== "string") {
    throw new Error("The deployed contract returned an invalid numeric value.");
  }
  return BigInt(value);
}

function numeric(value: unknown): number {
  return Number(amount(value));
}

function flag(value: unknown): boolean {
  if (typeof value !== "boolean")
    throw new Error("The deployed contract returned an invalid flag.");
  return value;
}

function addresses(value: unknown): string[] {
  return array(value, "address").map((entry) => getAddress(String(entry)));
}

function parseSummary(raw: unknown): CommitteeSummary {
  const result = tuple(raw, 12, "committee summary");
  return {
    status: numeric(result[0]),
    contribution: amount(result[1]),
    collateral: amount(result[2]),
    memberCount: numeric(result[3]),
    activeMemberCount: numeric(result[4]),
    currentRoundIndex: numeric(result[5]),
    fundingStart: amount(result[6]),
    fundingDeadline: amount(result[7]),
    roundDuration: amount(result[8]),
    resolutionDuration: amount(result[9]),
    proposalId: amount(result[10]),
    payoutOrder: addresses(result[11]),
  };
}

function parseMembers(raw: unknown, expected: number): CommitteeMember[] {
  const result = tuple(raw, 9, "member state");
  const fields = result.slice(0, 9).map((field, index) => array(field, `member field ${index}`));
  if (fields.some((field) => field.length !== expected)) {
    throw new Error("The deployed contract returned mismatched member state arrays.");
  }

  return Array.from({ length: expected }, (_, index) => ({
    address: getAddress(String(fields[0][index])),
    lockedCollateral: amount(fields[1][index]),
    claimablePayout: amount(fields[2][index]),
    refundableBalance: amount(fields[3][index]),
    defaultCount: amount(fields[4][index]),
    defaulted: flag(fields[5][index]),
    expelled: flag(fields[6][index]),
    receivedPayout: flag(fields[7][index]),
    deposited: flag(fields[8][index]),
  }));
}

function parseRound(raw: unknown): RoundInfo {
  const result = tuple(raw, 10, "round state");
  return {
    status: numeric(result[0]),
    recipient: getAddress(String(result[1])),
    deadline: amount(result[2]),
    resolutionDeadline: amount(result[3]),
    pot: amount(result[4]),
    shortfall: amount(result[5]),
    payoutExecuted: flag(result[6]),
    settledMemberCount: numeric(result[7]),
    obligations: array(result[8], "round obligation").map(flag),
    memberShortfalls: array(result[9], "member shortfall").map(amount),
  };
}

function parseProposal(raw: unknown): ProposalInfo {
  const result = tuple(raw, 11, "proposal");
  return {
    roundIndex: numeric(result[0]),
    eligibleVoterCount: numeric(result[1]),
    yesVotes: numeric(result[2]),
    noVotes: numeric(result[3]),
    recipient: getAddress(String(result[4])),
    recipientIsEligible: flag(result[5]),
    recipientVotedYes: flag(result[6]),
    curedRecipientConfirmed: flag(result[7]),
    blocked: flag(result[8]),
    executed: flag(result[9]),
    deadline: amount(result[10]),
  };
}

export function useCommitteeData(addresses: DeploymentAddresses, account: string | null) {
  return useQuery({
    queryKey: ["committee-data", addresses.committeeAddress, addresses.tokenAddress, account],
    enabled: Boolean(addresses.committeeAddress && addresses.tokenAddress),
    refetchInterval: 15_000,
    queryFn: async (): Promise<CommitteeData> => {
      const committee = new Contract(addresses.committeeAddress, COMMITTEE_ABI, readProvider);
      const token = new Contract(addresses.tokenAddress, MOCK_USDC_ABI, readProvider);

      const [committeeTokenValue, tokenNameValue, tokenSymbolValue, tokenDecimalsValue] =
        await Promise.all([
          committee.getFunction("token")(),
          token.getFunction("name")(),
          token.getFunction("symbol")(),
          token.getFunction("decimals")(),
        ]);
      if (getAddress(String(committeeTokenValue)) !== getAddress(addresses.tokenAddress)) {
        throw new Error("The configured MockUSDC address does not match the Committee's token.");
      }
      if (
        tokenNameValue !== "MockUSDC" ||
        tokenSymbolValue !== "mUSDC" ||
        amount(tokenDecimalsValue) !== 6n
      ) {
        throw new Error("The configured token is not the expected 6-decimal MockUSDC deployment.");
      }

      const summaryValue: unknown = await committee.getFunction("getCommitteeSummary")();
      const summary = parseSummary(summaryValue);
      const memberValue: unknown = await committee.getFunction("getAllMembersState")();
      const members = parseMembers(memberValue, summary.memberCount);
      const rounds = await Promise.all(
        Array.from({ length: summary.memberCount }, async (_, index) => {
          const value: unknown = await committee.getFunction("getRoundState")(index);
          return parseRound(value);
        }),
      );
      const proposal =
        summary.status === 2 && summary.proposalId > 0n
          ? parseProposal(
              await committee.getFunction("getResolutionProposalState")(summary.proposalId),
            )
          : null;

      let walletIsMember = false;
      let walletDefaulted = false;
      let walletExpelled = false;
      let walletBalance = 0n;
      let nativeBalance = 0n;
      let allowance = 0n;
      let walletLockedCollateral = 0n;
      let walletClaimable = 0n;
      let walletRefundable = 0n;
      if (account) {
        const [
          memberValue,
          defaultedValue,
          expelledValue,
          tokenBalanceValue,
          allowanceValue,
          lockedValue,
          claimableValue,
          refundableValue,
        ] = await Promise.all([
          committee.getFunction("isMember")(account),
          committee.getFunction("isDefaulted")(account),
          committee.getFunction("isExpelled")(account),
          token.getFunction("balanceOf")(account),
          token.getFunction("allowance")(account, addresses.committeeAddress),
          committee.getFunction("lockedCollateral")(account),
          committee.getFunction("claimablePayout")(account),
          committee.getFunction("refundableBalance")(account),
        ]);
        walletIsMember = flag(memberValue);
        walletDefaulted = flag(defaultedValue);
        walletExpelled = flag(expelledValue);
        walletBalance = amount(tokenBalanceValue);
        allowance = amount(allowanceValue);
        walletLockedCollateral = amount(lockedValue);
        walletClaimable = amount(claimableValue);
        walletRefundable = amount(refundableValue);
        nativeBalance = await readProvider.getBalance(account);
      }

      if (proposal && account) {
        const voterValue: unknown = await committee.getFunction("getResolutionMemberState")(
          summary.proposalId,
          account,
        );
        const voter = tuple(voterValue, 3, "voter state");
        proposal.viewerIsEligible = flag(voter[0]);
        proposal.viewerHasVoted = flag(voter[1]);
        proposal.viewerSupports = flag(voter[2]);
      }

      const latestBlock = await readProvider.getBlock("latest");
      if (!latestBlock) throw new Error("Fuji RPC did not return the latest block.");

      return {
        summary,
        members,
        rounds,
        proposal,
        blockTimestamp: BigInt(latestBlock.timestamp),
        walletIsMember,
        walletDefaulted,
        walletExpelled,
        walletBalance,
        nativeBalance,
        allowance,
        walletLockedCollateral,
        walletClaimable,
        walletRefundable,
      };
    },
  });
}
