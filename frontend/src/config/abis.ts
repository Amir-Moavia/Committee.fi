import type { InterfaceAbi } from "ethers";

export const COMMITTEE_ABI = [
  "function status() view returns (uint8)",
  "function fundingDeadline() view returns (uint256)",
  "function token() view returns (address)",
  "function getCommitteeSummary() view returns (uint8 committeeStatus,uint256 contribution,uint256 collateral,uint8 totalMembers,uint8 currentActiveMembers,uint8 roundIdx,uint256 fundingStart,uint256 fundingEnd,uint256 roundDur,uint256 resolutionDur,uint256 proposalId,address[] payoutOrder_)",
  "function getAllMembersState() view returns (address[] members,uint256[] lockedCollaterals,uint256[] claimablePayouts,uint256[] refundableBalances,uint256[] defaultCounts,bool[] defaultedFlags,bool[] expelledFlags,bool[] receivedPayoutFlags,bool[] depositedFlags)",
  "function getRoundState(uint8 roundIndex) view returns (uint8 roundStatus,address recipient,uint256 deadline,uint256 resolutionDeadline,uint256 pot,uint256 shortfall,bool payoutExecuted,uint8 settledMemberCount,bool[] obligationSatisfiedFlags,uint256[] memberShortfalls)",
  "function getResolutionProposalState(uint256 proposalId) view returns (uint8 roundIndex,uint8 eligibleVoterCount,uint8 yesVotes,uint8 noVotes,address recipient,bool recipientIsEligible,bool recipientVotedYes,bool curedRecipientConfirmed,bool partialSettlementBlocked,bool proposalExecuted,uint256 resolutionDeadline)",
  "function getResolutionMemberState(uint256 proposalId,address member) view returns (bool isEligibleVoter,bool memberHasVoted,bool support)",
  "function isMember(address member) view returns (bool)",
  "function isDefaulted(address member) view returns (bool)",
  "function isExpelled(address member) view returns (bool)",
  "function lockedCollateral(address member) view returns (uint256)",
  "function claimablePayout(address member) view returns (uint256)",
  "function refundableBalance(address member) view returns (uint256)",
  "function depositCollateral()",
  "function contribute()",
  "function settleRound()",
  "function cancelCommittee()",
  "function claimPayout()",
  "function withdrawExitBalances()",
] satisfies InterfaceAbi;

export const MOCK_USDC_ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner,address spender) view returns (uint256)",
  "function approve(address spender,uint256 value) returns (bool)",
  "function faucet()",
] satisfies InterfaceAbi;
