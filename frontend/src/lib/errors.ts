const CONTRACT_MESSAGES: Record<string, string> = {
  AlreadyContributed: "You already contributed to this round.",
  CollateralAlreadyDeposited: "Collateral has already been deposited for this member.",
  ContributionsIncomplete: "The round is not ready to settle yet.",
  DeadlineExpired: "The on-chain deadline has passed for this action.",
  FundingDeadlineExpired: "The collateral funding deadline has passed.",
  ERC20InsufficientBalance: "The wallet does not hold enough mUSDC for this transaction.",
  ERC20InsufficientAllowance: "Approve the required mUSDC amount before continuing.",
  InsufficientAllowance: "Approve the required mUSDC amount before continuing.",
  InvalidState: "This action is not available in the committee's current state.",
  NothingToWithdraw: "There is no payout or exit balance available for this wallet.",
  Unauthorized: "This wallet is not eligible for this action.",
};

function errorRecord(error: unknown): Record<string, unknown> {
  if (error && typeof error === "object") return error as Record<string, unknown>;
  return {};
}

export function explainError(error: unknown): string {
  const record = errorRecord(error);
  const code = record.code;
  if (code === 4001 || code === "ACTION_REJECTED") {
    return "Transaction cancelled in your wallet.";
  }

  const nested = errorRecord(record.error);
  const data = errorRecord(record.data);
  const errorName = [record.errorName, nested.errorName, data.errorName].find(
    (value): value is string => typeof value === "string",
  );
  if (errorName && CONTRACT_MESSAGES[errorName]) return CONTRACT_MESSAGES[errorName];

  const messages = [record.shortMessage, record.reason, record.message, nested.message];
  const message = messages.find((value): value is string => typeof value === "string");
  if (message) {
    const customError = message.match(/\b([A-Z][A-Za-z0-9]+)\(/)?.[1];
    if (customError && CONTRACT_MESSAGES[customError]) return CONTRACT_MESSAGES[customError];
    return message;
  }

  return "The request failed. Check the wallet, network, and transaction details, then try again.";
}
