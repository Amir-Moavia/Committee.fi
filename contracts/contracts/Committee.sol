// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title Committee
 * @notice Isolated escrow and lifecycle contract for a single Committee.fi savings circle.
 * @dev Implements committee initialization, collateral custody, fixed contributions, round
 *      settlement with auto-replenishment, 1:1 collateral slashing, default resolution pause
 *      with voter snapshots and voting controls, and partial/full self-cure and single-sponsor
 *      cure accounting.
 */
contract Committee is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant MIN_MEMBERS = 3;
    uint8 public constant MAX_MEMBERS = 5;
    uint256 public constant MIN_DURATION = 60 seconds;
    uint256 public constant MAX_DURATION = 365 days;

    enum CommitteeStatus {
        FUNDING,
        ACTIVE,
        PAUSED_DEFAULT,
        COMPLETED,
        DISSOLVED,
        CANCELLED
    }

    enum RoundStatus {
        PENDING,
        ACTIVE,
        DEFAULT_RESOLUTION,
        SETTLED,
        SKIPPED_EXPELLED,
        DISSOLVED
    }

    struct Round {
        RoundStatus status;
        address recipient;
        uint256 startedAt;
        uint256 deadline;
        uint256 resolutionDeadline;
        uint256 pot;
        uint256 shortfall;
        bool payoutExecuted;
        uint8 settledMemberCount;
        uint8 paidCount;
    }

    struct ResolutionProposal {
        uint8 roundIndex;
        uint8 eligibleVoterCount;
        uint8 yesVotes;
        uint8 noVotes;
        address recipient;
        bool recipientIsEligible;
        bool recipientVotedYes;
        bool curedRecipientConfirmed;
        bool partialSettlementBlocked;
        bool proposalExecuted;
        uint256 resolutionDeadline;
    }

    // --- Immutable Circle Configuration ---
    IERC20 public immutable token;
    address public immutable creator;
    uint256 public immutable contributionAmount;
    uint256 public immutable collateralAmount;
    uint8 public immutable memberCount;
    uint256 public immutable fundingStartedAt;
    uint256 public immutable fundingDeadline;
    uint256 public immutable roundDuration;
    uint256 public immutable resolutionDuration;

    // --- Mutable Lifecycle & Counter State ---
    CommitteeStatus public status;
    uint8 public activeMemberCount;
    uint8 public expelledMembersCount;
    uint8 public activeDefaultedCount;
    uint8 public currentRoundIndex;
    uint8 public collateralDepositedCount;
    uint256 public resolutionProposalId;
    uint256 public totalTrackedLiability;

    address[] private _payoutOrder;

    // --- Member State ---
    mapping(address => bool) public isMember;
    mapping(address => bool) public collateralDeposited;
    mapping(address => bool) public isDefaulted;
    mapping(address => bool) public isExpelled;
    mapping(address => bool) public hasReceivedPayout;
    mapping(address => uint256) public defaultCount;

    // --- Tracked Liability Ledgers ---
    mapping(address => uint256) public lockedCollateral;
    mapping(address => uint256) public claimablePayout;
    mapping(address => uint256) public refundableBalance;

    // --- Round & Unallocated Sub-Ledgers ---
    mapping(uint8 => Round) public rounds;
    mapping(uint8 => mapping(address => bool)) public hasContributed;
    mapping(uint8 => mapping(address => uint256)) public memberShortfallOwed;
    mapping(uint8 => mapping(address => uint256)) public unallocatedCash;
    mapping(uint8 => mapping(address => uint256)) public unallocatedMemberCure;
    mapping(uint8 => mapping(address => uint256)) public unallocatedSponsorCure;
    mapping(uint8 => mapping(address => uint256)) public unallocatedSlashedCollateral;
    mapping(uint8 => mapping(address => address)) public sponsorAddress;

    // --- Resolution Proposal Snapshots ---
    mapping(uint256 => ResolutionProposal) public proposals;
    mapping(uint256 => mapping(address => bool)) public snapshotEligibleVoter;
    mapping(uint256 => mapping(address => bool)) public hasVoted;
    mapping(uint256 => mapping(address => bool)) public votedSupport;

    // --- Custom Errors ---
    error InvalidToken();
    error InvalidMemberCount();
    error ZeroAddress();
    error DuplicateMember();
    error CreatorNotMember();
    error InvalidPayoutOrder();
    error InvalidContributionAmount();
    error InvalidCollateralAmount();
    error InvalidDuration();
    error Unauthorized();
    error InvalidState();
    error FundingDeadlineExpired();
    error FundingDeadlineNotExpired();
    error CollateralAlreadyDeposited();
    error NothingToWithdraw();
    error InvalidRoundIndex();
    error AlreadyContributed();
    error DeadlineExpired();
    error IncorrectContributionAmount();
    error InsufficientAllowance();
    error ContributionsIncomplete();
    error RoundAlreadySettled();
    error NotDefaulted();
    error InvalidCureAmount();
    error ExceedsShortfall();
    error SponsorInDefault();
    error DuplicateSponsor();
    error ResolutionDeadlineNotExpired();
    error AlreadyVoted();
    error PartialSettlementIsBlocked();
    error ProposalAlreadyExecuted();
    error StrictMajorityNotReached();
    error PartialSettlementExecutionUnavailable();

    // --- Events ---
    event CollateralDeposited(address indexed member, uint256 amount, uint8 depositedCount);
    event CommitteeActivated(uint8 indexed roundIndex, uint256 roundDeadline);
    event CommitteeCancelled(address indexed cancelledBy, uint256 timestamp);
    event ExitBalanceWithdrawn(address indexed recipient, uint256 amount);
    event ContributionMade(address indexed member, uint8 indexed roundIndex, uint256 amount);
    event RoundSettled(uint8 indexed roundIndex, address indexed recipient, uint256 grossPot, uint256 replenishedCollateral, uint256 claimablePayout);
    event PayoutClaimed(address indexed recipient, uint256 amount);
    event DefaultResolutionStarted(
        uint8 indexed roundIndex,
        uint256 indexed proposalId,
        uint256 shortfall,
        uint256 resolutionDeadline,
        uint8 eligibleVoterCount
    );
    event DefaultCured(
        uint8 indexed roundIndex,
        address indexed defaulter,
        address indexed payer,
        uint256 amount,
        uint256 remainingMemberShortfall,
        uint256 remainingRoundShortfall
    );
    event CommitteeResumed(uint8 indexed roundIndex, uint256 indexed proposalId);
    event CommitteeDissolved(
        uint8 indexed roundIndex,
        uint256 forfeitedPool,
        uint8 eligibleRecipientCount
    );
    event PartialSettlementRejected(
        uint8 indexed roundIndex,
        uint256 indexed proposalId,
        address indexed recipient
    );
    event CuredRecipientApprovalPending(
        uint8 indexed roundIndex,
        uint256 indexed proposalId,
        address indexed recipient
    );
    event MemberExpelled(
        uint8 indexed roundIndex,
        address indexed member,
        uint256 indexed proposalId
    );
    event PartialSettlementExecuted(
        uint8 indexed roundIndex,
        uint256 indexed proposalId,
        address indexed recipient,
        uint8 expelledCount
    );

    /**
     * @notice Initializes an isolated Committee escrow instance.
     * @param _token Approved ERC-20 token address (MockUSDC, 6 decimals).
     * @param _creator Explicit circle creator address (forwarded by CommitteeFactory).
     * @param members Distinct member addresses (3 to 5).
     * @param payoutOrder_ Exact 1-to-1 permutation of `members` defining round recipients.
     * @param _contributionAmount Fixed round contribution `C` (> 0).
     * @param _collateralAmount Required upfront collateral `K` (`C <= K <= (N - 1) * C`).
     * @param _fundingDuration Collateral deposit window in seconds.
     * @param _roundDuration Duration of each active round in seconds.
     * @param _resolutionDuration Default resolution window in seconds.
     */
    constructor(
        address _token,
        address _creator,
        address[] memory members,
        address[] memory payoutOrder_,
        uint256 _contributionAmount,
        uint256 _collateralAmount,
        uint256 _fundingDuration,
        uint256 _roundDuration,
        uint256 _resolutionDuration
    ) {
        if (_token == address(0)) revert InvalidToken();
        if (_creator == address(0)) revert ZeroAddress();

        uint256 len = members.length;
        if (len < MIN_MEMBERS || len > MAX_MEMBERS) revert InvalidMemberCount();
        if (payoutOrder_.length != len) revert InvalidPayoutOrder();
        if (_contributionAmount == 0) revert InvalidContributionAmount();

        uint256 maxCollateral = (len - 1) * _contributionAmount;
        if (_collateralAmount < _contributionAmount || _collateralAmount > maxCollateral) {
            revert InvalidCollateralAmount();
        }

        if (
            _fundingDuration < MIN_DURATION ||
            _fundingDuration > MAX_DURATION ||
            _roundDuration < MIN_DURATION ||
            _roundDuration > MAX_DURATION ||
            _resolutionDuration < MIN_DURATION ||
            _resolutionDuration > MAX_DURATION
        ) {
            revert InvalidDuration();
        }

        bool creatorFound = false;
        for (uint256 i = 0; i < len; ++i) {
            address member = members[i];
            if (member == address(0)) revert ZeroAddress();
            if (isMember[member]) revert DuplicateMember();
            isMember[member] = true;
            if (member == _creator) {
                creatorFound = true;
            }
        }
        if (!creatorFound) revert CreatorNotMember();

        for (uint256 i = 0; i < len; ++i) {
            address slotRecipient = payoutOrder_[i];
            if (slotRecipient == address(0)) revert ZeroAddress();
            if (!isMember[slotRecipient]) revert InvalidPayoutOrder();
            for (uint256 j = 0; j < i; ++j) {
                if (_payoutOrder[j] == slotRecipient) revert InvalidPayoutOrder();
            }
            _payoutOrder.push(slotRecipient);
            rounds[uint8(i)].recipient = slotRecipient;
            rounds[uint8(i)].status = RoundStatus.PENDING;
        }

        token = IERC20(_token);
        creator = _creator;
        contributionAmount = _contributionAmount;
        collateralAmount = _collateralAmount;
        memberCount = uint8(len);
        activeMemberCount = uint8(len);
        fundingStartedAt = block.timestamp;
        fundingDeadline = block.timestamp + _fundingDuration;
        roundDuration = _roundDuration;
        resolutionDuration = _resolutionDuration;
        status = CommitteeStatus.FUNDING;
    }

    /**
     * @notice Deposits exact `collateralAmount` for the calling member during FUNDING.
     * @dev Activates Round 0 automatically once all `memberCount` members have deposited.
     */
    function depositCollateral() external nonReentrant {
        if (status != CommitteeStatus.FUNDING) revert InvalidState();
        if (!isMember[msg.sender]) revert Unauthorized();
        if (block.timestamp > fundingDeadline) revert FundingDeadlineExpired();
        if (collateralDeposited[msg.sender]) revert CollateralAlreadyDeposited();

        collateralDeposited[msg.sender] = true;
        lockedCollateral[msg.sender] = collateralAmount;
        collateralDepositedCount += 1;
        totalTrackedLiability += collateralAmount;

        token.safeTransferFrom(msg.sender, address(this), collateralAmount);
        emit CollateralDeposited(msg.sender, collateralAmount, collateralDepositedCount);

        if (collateralDepositedCount == memberCount) {
            status = CommitteeStatus.ACTIVE;
            rounds[0].status = RoundStatus.ACTIVE;
            rounds[0].startedAt = block.timestamp;
            rounds[0].deadline = block.timestamp + roundDuration;
            emit CommitteeActivated(0, rounds[0].deadline);
        }
    }

    /**
     * @notice Cancels the committee during FUNDING before activation.
     * @dev Only `creator` may cancel before `fundingDeadline`; any member may cancel after expiry.
     */
    function cancelCommittee() external {
        if (status != CommitteeStatus.FUNDING) revert InvalidState();
        if (!isMember[msg.sender]) revert Unauthorized();
        if (block.timestamp <= fundingDeadline && msg.sender != creator) {
            revert FundingDeadlineNotExpired();
        }

        status = CommitteeStatus.CANCELLED;
        emit CommitteeCancelled(msg.sender, block.timestamp);
    }

    /**
     * @notice Contributes the exact fixed amount to the active round.
     * @dev Contributions remain tracked until normal round settlement reallocates the round pot.
     */
    function contribute() external nonReentrant {
        uint8 roundIndex = currentRoundIndex;
        Round storage r = rounds[roundIndex];

        if (status != CommitteeStatus.ACTIVE) revert InvalidState();
        if (r.status != RoundStatus.ACTIVE) revert InvalidState();
        if (!isMember[msg.sender] || isExpelled[msg.sender]) revert Unauthorized();
        if (block.timestamp > r.deadline) revert DeadlineExpired();
        if (hasContributed[roundIndex][msg.sender]) revert AlreadyContributed();
        if (token.allowance(msg.sender, address(this)) < contributionAmount) {
            revert InsufficientAllowance();
        }

        hasContributed[roundIndex][msg.sender] = true;
        r.pot += contributionAmount;
        r.paidCount += 1;
        unallocatedCash[roundIndex][msg.sender] += contributionAmount;
        totalTrackedLiability += contributionAmount;

        token.safeTransferFrom(msg.sender, address(this), contributionAmount);
        emit ContributionMade(msg.sender, roundIndex, contributionAmount);
    }

    /**
     * @notice Settles a fully paid round or processes missed contributions after the deadline.
     * @dev Successful payouts reallocate tracked liability without transferring recipient tokens.
     */
    function settleRound() external nonReentrant {
        if (status != CommitteeStatus.ACTIVE) revert InvalidState();

        uint8 roundIndex = currentRoundIndex;
        Round storage r = rounds[roundIndex];
        if (r.status != RoundStatus.ACTIVE) revert RoundAlreadySettled();
        if (r.payoutExecuted) revert RoundAlreadySettled();

        if (r.paidCount == activeMemberCount) {
            if (r.shortfall != 0) revert InvalidState();
            _finalizeRoundPayout(roundIndex);
            return;
        }

        if (block.timestamp <= r.deadline) revert ContributionsIncomplete();

        _settleMissedContributions(roundIndex, r);
        if (r.shortfall == 0) {
            _finalizeRoundPayout(roundIndex);
        } else {
            _startDefaultResolution(roundIndex, r);
        }
    }

    /**
     * @dev Covers unpaid obligations from collateral after the contribution deadline.
     */
    function _settleMissedContributions(uint8 roundIndex, Round storage r) internal {
        for (uint8 i = 0; i < memberCount; ++i) {
            address member = _payoutOrder[i];
            if (isExpelled[member] || hasContributed[roundIndex][member]) continue;

            uint256 collateral = lockedCollateral[member];
            if (collateral >= contributionAmount) {
                lockedCollateral[member] = collateral - contributionAmount;
                r.pot += contributionAmount;
                unallocatedSlashedCollateral[roundIndex][member] += contributionAmount;
                hasContributed[roundIndex][member] = true;
                r.paidCount += 1;
                defaultCount[member] += 1;
            } else {
                lockedCollateral[member] = 0;
                r.pot += collateral;
                unallocatedSlashedCollateral[roundIndex][member] += collateral;

                uint256 shortfall = contributionAmount - collateral;
                memberShortfallOwed[roundIndex][member] = shortfall;
                r.shortfall += shortfall;
                isDefaulted[member] = true;
                activeDefaultedCount += 1;
            }
        }
    }

    /**
     * @dev Pauses an uncovered round and snapshots the voters for its resolution proposal.
     */
    function _startDefaultResolution(uint8 roundIndex, Round storage r) internal {
        status = CommitteeStatus.PAUSED_DEFAULT;
        r.status = RoundStatus.DEFAULT_RESOLUTION;
        r.resolutionDeadline = block.timestamp + resolutionDuration;

        uint256 proposalId = ++resolutionProposalId;
        ResolutionProposal storage proposal = proposals[proposalId];
        proposal.roundIndex = roundIndex;
        proposal.recipient = r.recipient;
        proposal.recipientIsEligible = !isDefaulted[r.recipient];
        proposal.resolutionDeadline = r.resolutionDeadline;

        for (uint8 i = 0; i < memberCount; ++i) {
            address member = _payoutOrder[i];
            if (isMember[member] && !isExpelled[member] && !isDefaulted[member]) {
                snapshotEligibleVoter[proposalId][member] = true;
                proposal.eligibleVoterCount += 1;
            }
        }

        emit DefaultResolutionStarted(
            roundIndex,
            proposalId,
            r.shortfall,
            r.resolutionDeadline,
            proposal.eligibleVoterCount
        );
    }

    /**
     * @notice Cures part or all of an uncovered defaulter's shortfall during DEFAULT_RESOLUTION.
     * @dev Supports self-cures and at most one distinct non-defaulted external sponsor per defaulter per round.
     *      Transitions back to ACTIVE when `rounds[r].shortfall` reaches zero without auto-settling.
     */
    function cureDefault(address defaulter, uint256 amount) external nonReentrant {
        uint8 roundIndex = currentRoundIndex;
        Round storage r = rounds[roundIndex];

        if (status != CommitteeStatus.PAUSED_DEFAULT || r.status != RoundStatus.DEFAULT_RESOLUTION) {
            revert InvalidState();
        }
        if (block.timestamp > r.resolutionDeadline) revert DeadlineExpired();
        if (defaulter == address(0)) revert ZeroAddress();
        if (!isDefaulted[defaulter]) revert NotDefaulted();
        if (amount == 0) revert InvalidCureAmount();

        uint256 owed = memberShortfallOwed[roundIndex][defaulter];
        if (amount > owed) revert ExceedsShortfall();

        bool isSelfCure = (msg.sender == defaulter);
        if (!isSelfCure) {
            if (isDefaulted[msg.sender]) revert SponsorInDefault();
            address existingSponsor = sponsorAddress[roundIndex][defaulter];
            if (existingSponsor != address(0) && existingSponsor != msg.sender) {
                revert DuplicateSponsor();
            }
            if (existingSponsor == address(0)) {
                sponsorAddress[roundIndex][defaulter] = msg.sender;
            }
        }

        if (token.allowance(msg.sender, address(this)) < amount) {
            revert InsufficientAllowance();
        }

        if (isSelfCure) {
            unallocatedMemberCure[roundIndex][defaulter] += amount;
        } else {
            unallocatedSponsorCure[roundIndex][defaulter] += amount;
        }

        uint256 remainingMemberShortfall = owed - amount;
        memberShortfallOwed[roundIndex][defaulter] = remainingMemberShortfall;
        r.pot += amount;
        r.shortfall -= amount;
        totalTrackedLiability += amount;

        if (remainingMemberShortfall == 0) {
            isDefaulted[defaulter] = false;
            activeDefaultedCount -= 1;
            hasContributed[roundIndex][defaulter] = true;
            r.paidCount += 1;
            defaultCount[defaulter] += 1;
        }

        if (r.shortfall == 0) {
            status = CommitteeStatus.ACTIVE;
            r.status = RoundStatus.ACTIVE;
        }

        token.safeTransferFrom(msg.sender, address(this), amount);

        emit DefaultCured(
            roundIndex,
            defaulter,
            msg.sender,
            amount,
            remainingMemberShortfall,
            r.shortfall
        );

        if (remainingMemberShortfall == 0 && r.shortfall > 0) {
            uint256 proposalId = resolutionProposalId;
            ResolutionProposal storage proposal = proposals[proposalId];
            if (
                proposal.roundIndex == roundIndex &&
                proposal.recipient == defaulter &&
                !proposal.recipientIsEligible &&
                !proposal.proposalExecuted &&
                !proposal.partialSettlementBlocked &&
                _hasStrictMajority(proposal)
            ) {
                emit CuredRecipientApprovalPending(roundIndex, proposalId, defaulter);
            }
        }

        if (r.shortfall == 0) {
            emit CommitteeResumed(roundIndex, resolutionProposalId);
        }
    }

    /**
     * @notice Records an immutable vote on the active default-resolution proposal.
     * @dev A strict majority and the non-defaulting recipient's YES vote execute the standard
     *      partial-settlement path. Defaulting and cured-recipient paths remain separate.
     */
    function votePartialSettlement(bool support) external {
        (uint8 roundIndex, uint256 proposalId) = _requirePendingResolutionProposal();
        ResolutionProposal storage proposal = proposals[proposalId];

        if (!snapshotEligibleVoter[proposalId][msg.sender]) revert Unauthorized();
        if (hasVoted[proposalId][msg.sender]) revert AlreadyVoted();

        bool majorityReachedBeforeVote = _hasStrictMajority(proposal);
        hasVoted[proposalId][msg.sender] = true;
        votedSupport[proposalId][msg.sender] = support;

        if (support) {
            proposal.yesVotes += 1;
            if (msg.sender == proposal.recipient) {
                proposal.recipientVotedYes = true;
            }
        } else {
            proposal.noVotes += 1;
            if (proposal.recipientIsEligible && msg.sender == proposal.recipient) {
                proposal.partialSettlementBlocked = true;
                emit PartialSettlementRejected(roundIndex, proposalId, proposal.recipient);
            }
        }

        if (
            !majorityReachedBeforeVote &&
            _hasStrictMajority(proposal) &&
            !proposal.recipientIsEligible &&
            !isDefaulted[proposal.recipient]
        ) {
            emit CuredRecipientApprovalPending(roundIndex, proposalId, proposal.recipient);
        }

        if (
            proposal.recipientIsEligible &&
            proposal.recipientVotedYes &&
            _hasStrictMajority(proposal)
        ) {
            _executeEligibleRecipientPartialSettlement(roundIndex, proposalId);
        }
    }

    /**
     * @dev Executes partial settlement for a non-defaulting scheduled recipient once strict
     *      majority and recipient YES consent are both recorded in the immutable snapshot.
     *      Routes to immediate dissolution without `MemberExpelled` if `< 2` active members remain.
     */
    function _executeEligibleRecipientPartialSettlement(
        uint8 roundIndex,
        uint256 proposalId
    ) internal {
        ResolutionProposal storage proposal = proposals[proposalId];
        Round storage round = rounds[roundIndex];

        if (status != CommitteeStatus.PAUSED_DEFAULT) revert InvalidState();
        if (round.status != RoundStatus.DEFAULT_RESOLUTION) revert InvalidState();
        if (proposal.roundIndex != roundIndex) revert InvalidState();
        if (proposal.proposalExecuted) revert ProposalAlreadyExecuted();
        if (proposal.partialSettlementBlocked) revert PartialSettlementIsBlocked();
        if (block.timestamp > round.resolutionDeadline) revert DeadlineExpired();
        if (!proposal.recipientIsEligible || !proposal.recipientVotedYes) revert InvalidState();
        if (!_hasStrictMajority(proposal)) revert StrictMajorityNotReached();
        if (proposalId != resolutionProposalId || proposal.recipient != round.recipient) {
            revert InvalidState();
        }

        address recipient = proposal.recipient;
        if (isDefaulted[recipient] || isExpelled[recipient]) revert InvalidState();
        if (activeDefaultedCount > activeMemberCount) revert InvalidState();

        uint8 unresolvedDefaultCount;
        for (uint8 i = 0; i < memberCount; ++i) {
            address member = _payoutOrder[i];
            if (!isDefaulted[member]) continue;
            if (memberShortfallOwed[roundIndex][member] == 0) revert InvalidState();
            unresolvedDefaultCount += 1;
        }
        if (unresolvedDefaultCount != activeDefaultedCount) revert InvalidState();

        proposal.proposalExecuted = true;

        if (activeMemberCount - activeDefaultedCount < 2) {
            _dissolveCommittee(roundIndex);
            return;
        }

        uint8 expelledCount;
        for (uint8 i = 0; i < memberCount; ++i) {
            address member = _payoutOrder[i];
            if (!isDefaulted[member]) continue;

            isExpelled[member] = true;
            expelledMembersCount += 1;
            activeMemberCount -= 1;
            isDefaulted[member] = false;
            activeDefaultedCount -= 1;
            defaultCount[member] += 1;
            memberShortfallOwed[roundIndex][member] = 0;
            expelledCount += 1;

            emit MemberExpelled(roundIndex, member, proposalId);
        }

        if (activeDefaultedCount != 0 || expelledCount != unresolvedDefaultCount) {
            revert InvalidState();
        }

        round.shortfall = 0;
        status = CommitteeStatus.ACTIVE;

        _finalizeRoundPayout(roundIndex);
        emit PartialSettlementExecuted(roundIndex, proposalId, recipient, expelledCount);
    }

    /**
     * @notice Confirms a majority-approved partial settlement as a cured scheduled recipient.
     * @dev Cured-recipient execution remains unavailable until its explicit-consent path is added.
     */
    function confirmCuredRecipientPartialSettlement() external view {
        (, uint256 proposalId) = _requirePendingResolutionProposal();
        ResolutionProposal storage proposal = proposals[proposalId];

        if (msg.sender != proposal.recipient || proposal.recipientIsEligible) {
            revert Unauthorized();
        }
        if (isDefaulted[msg.sender] || isExpelled[msg.sender]) revert InvalidState();
        if (!_hasStrictMajority(proposal)) revert StrictMajorityNotReached();

        revert PartialSettlementExecutionUnavailable();
    }

    /**
     * @notice Blocks partial settlement at the request of a cured recipient excluded from the snapshot.
     * @dev This does not block cures or normal settlement after every shortfall is cured.
     */
    function rejectCuredRecipientPartialSettlement() external {
        (uint8 roundIndex, uint256 proposalId) = _requirePendingResolutionProposal();
        ResolutionProposal storage proposal = proposals[proposalId];

        if (msg.sender != proposal.recipient || proposal.recipientIsEligible) {
            revert Unauthorized();
        }
        if (isDefaulted[msg.sender] || isExpelled[msg.sender]) revert InvalidState();

        proposal.partialSettlementBlocked = true;
        emit PartialSettlementRejected(roundIndex, proposalId, proposal.recipient);
    }

    function _requirePendingResolutionProposal()
        internal
        view
        returns (uint8 roundIndex, uint256 proposalId)
    {
        if (status != CommitteeStatus.PAUSED_DEFAULT) revert InvalidState();

        roundIndex = currentRoundIndex;
        Round storage round = rounds[roundIndex];
        if (round.status != RoundStatus.DEFAULT_RESOLUTION) revert InvalidState();

        proposalId = resolutionProposalId;
        ResolutionProposal storage proposal = proposals[proposalId];
        if (proposal.roundIndex != roundIndex) revert InvalidState();
        if (proposal.proposalExecuted) revert ProposalAlreadyExecuted();
        if (proposal.partialSettlementBlocked) revert PartialSettlementIsBlocked();
        if (block.timestamp > round.resolutionDeadline) revert DeadlineExpired();
    }

    function _hasStrictMajority(ResolutionProposal storage proposal) internal view returns (bool) {
        return uint256(proposal.yesVotes) * 2 > proposal.eligibleVoterCount;
    }

    /**
     * @notice Permissionlessly dissolves a paused committee after the resolution deadline expires uncured.
     * @dev Refunds cash, member/sponsor cures, and non-defaulted collateral, and distributes
     *      unresolved defaulters' forfeited collateral per the 3-tier eligibility & dust rules.
     */
    function dissolveCommittee() external {
        uint8 roundIndex = currentRoundIndex;
        Round storage r = rounds[roundIndex];

        if (
            status != CommitteeStatus.PAUSED_DEFAULT ||
            r.status != RoundStatus.DEFAULT_RESOLUTION ||
            r.shortfall == 0
        ) {
            revert InvalidState();
        }
        if (block.timestamp <= r.resolutionDeadline) {
            revert ResolutionDeadlineNotExpired();
        }

        _dissolveCommittee(roundIndex);
    }

    /**
     * @dev Immediately dissolves the committee at round `r` without checking `resolutionDeadline`.
     *      Used by both external `dissolveCommittee()` and immediate `< 2` active dissolution.
     */
    function _dissolveCommittee(uint8 r) internal {
        (uint256 forfeitedPool, uint8 eligibleCount) = _unwindRoundAndDistribute(r, true);

        status = CommitteeStatus.DISSOLVED;
        rounds[r].status = RoundStatus.DISSOLVED;

        emit CommitteeDissolved(r, forfeitedPool, eligibleCount);
    }

    /**
     * @dev Executes the 10-step unwind, refund, default-recording, and forfeiture-distribution
     *      sequence for round `r` while preserving `totalTrackedLiability`.
     */
    function _unwindRoundAndDistribute(
        uint8 r,
        bool isDissolution
    ) internal returns (uint256 forfeitedPool, uint8 eligibleCount) {
        uint256[5] memory forfeitable;
        bool[5] memory wasUnresolvedDefaulter;

        // 1-2. Capture unresolved-default status & forfeitable collateral, and credit refunds
        for (uint8 i = 0; i < memberCount; ++i) {
            address m = _payoutOrder[i];

            uint256 cash = unallocatedCash[r][m];
            if (cash > 0) refundableBalance[m] += cash;

            uint256 memberCure = unallocatedMemberCure[r][m];
            if (memberCure > 0) refundableBalance[m] += memberCure;

            uint256 sponsorCure = unallocatedSponsorCure[r][m];
            if (sponsorCure > 0) refundableBalance[sponsorAddress[r][m]] += sponsorCure;

            uint256 slashed = unallocatedSlashedCollateral[r][m];
            if (isDefaulted[m]) {
                wasUnresolvedDefaulter[i] = true;
                forfeitable[i] = slashed;
                forfeitedPool += slashed;
            } else if (!isExpelled[m] && slashed > 0) {
                refundableBalance[m] += slashed;
            }
        }

        // 3-4. Record historical defaults once, expel only if !isDissolution, and clear active flags
        for (uint8 i = 0; i < memberCount; ++i) {
            if (!wasUnresolvedDefaulter[i]) continue;
            address defaulter = _payoutOrder[i];
            defaultCount[defaulter] += 1;
            memberShortfallOwed[r][defaulter] = 0;
            isDefaulted[defaulter] = false;
            if (!isDissolution) {
                isExpelled[defaulter] = true;
                expelledMembersCount += 1;
                activeMemberCount -= 1;
            }
        }
        rounds[r].shortfall = 0;
        activeDefaultedCount = 0;

        // 5-7. Compute 3-tier eligible recipients and distribute forfeitedPool (or E == 0 fallback)
        address[5] memory eligible;
        (eligible, eligibleCount) = _selectForfeitedPoolRecipients(r, wasUnresolvedDefaulter);

        if (forfeitedPool > 0) {
            if (eligibleCount > 0) {
                uint256 baseShare = forfeitedPool / eligibleCount;
                uint256 dust = forfeitedPool % eligibleCount;
                for (uint8 i = 0; i < eligibleCount; ++i) {
                    uint256 share = baseShare + (i == 0 ? dust : 0);
                    if (share > 0) {
                        refundableBalance[eligible[i]] += share;
                    }
                }
            } else {
                for (uint8 i = 0; i < memberCount; ++i) {
                    if (wasUnresolvedDefaulter[i] && forfeitable[i] > 0) {
                        refundableBalance[_payoutOrder[i]] += forfeitable[i];
                    }
                }
            }
        }

        // 8. Zero roundPot[r] and all round-r unallocated sub-ledgers
        rounds[r].pot = 0;
        for (uint8 i = 0; i < memberCount; ++i) {
            address m = _payoutOrder[i];
            unallocatedCash[r][m] = 0;
            unallocatedMemberCure[r][m] = 0;
            unallocatedSponsorCure[r][m] = 0;
            unallocatedSlashedCollateral[r][m] = 0;
        }
    }

    /**
     * @dev Evaluates the 3-tier eligibility priority order for `forfeitedPool` distribution.
     */
    function _selectForfeitedPoolRecipients(
        uint8 r,
        bool[5] memory wasUnresolvedDefaulter
    ) internal view returns (address[5] memory eligible, uint8 count) {
        // Tier 1: non-expelled, non-defaulting members who have not yet received a payout
        for (uint8 i = 0; i < memberCount; ++i) {
            address m = _payoutOrder[i];
            if (!isExpelled[m] && !wasUnresolvedDefaulter[i] && !hasReceivedPayout[m]) {
                eligible[count++] = m;
            }
        }
        if (count > 0) return (eligible, count);

        // Tier 2: non-expelled, non-defaulting members who contributed/covered/cured in round r
        for (uint8 i = 0; i < memberCount; ++i) {
            address m = _payoutOrder[i];
            if (!isExpelled[m] && !wasUnresolvedDefaulter[i] && hasContributed[r][m]) {
                eligible[count++] = m;
            }
        }
        if (count > 0) return (eligible, count);

        // Tier 3: all non-expelled, non-defaulting active members
        for (uint8 i = 0; i < memberCount; ++i) {
            address m = _payoutOrder[i];
            if (!isExpelled[m] && !wasUnresolvedDefaulter[i]) {
                eligible[count++] = m;
            }
        }
    }

    /**
     * @notice Allocates a settled round pot and advances the round schedule.
     * @dev This reallocates tracked liability; it never changes aggregate totalTrackedLiability.
     */
    function _finalizeRoundPayout(uint8 roundIndex) internal {
        Round storage r = rounds[roundIndex];
        address recipient = r.recipient;
        if (isExpelled[recipient]) revert InvalidState();

        uint256 grossPot = r.pot;
        uint256 remainingContributionRounds = _remainingContributionRounds(roundIndex);
        uint256 futureExposure = remainingContributionRounds * contributionAmount;
        uint256 missingCollateral =
            collateralAmount > lockedCollateral[recipient]
                ? collateralAmount - lockedCollateral[recipient]
                : 0;
        uint256 replenish = missingCollateral;
        if (futureExposure < replenish) replenish = futureExposure;
        if (grossPot < replenish) replenish = grossPot;

        uint256 netClaimable = grossPot - replenish;

        r.pot = 0;
        for (uint8 i = 0; i < memberCount; ++i) {
            address member = _payoutOrder[i];
            unallocatedCash[roundIndex][member] = 0;
            unallocatedMemberCure[roundIndex][member] = 0;
            unallocatedSponsorCure[roundIndex][member] = 0;
            unallocatedSlashedCollateral[roundIndex][member] = 0;
        }

        if (replenish > 0) {
            lockedCollateral[recipient] += replenish;
        }
        if (netClaimable > 0) {
            claimablePayout[recipient] += netClaimable;
        }

        r.status = RoundStatus.SETTLED;
        r.payoutExecuted = true;
        r.settledMemberCount = activeMemberCount;
        r.paidCount = activeMemberCount;
        r.shortfall = 0;
        hasReceivedPayout[recipient] = true;

        emit RoundSettled(roundIndex, recipient, grossPot, replenish, netClaimable);

        _advanceRoundSchedule(roundIndex);
    }

    /**
     * @dev Returns the derived number of unexecuted, non-expelled payout slots from `startIndex`.
     *      This counter is never stored or decremented; callers normally include the current slot.
     */
    function _remainingPayoutSlots(uint8 startIndex) internal view returns (uint8 count) {
        for (uint8 i = startIndex; i < memberCount; ++i) {
            Round storage scheduledRound = rounds[i];
            if (
                !isExpelled[scheduledRound.recipient] &&
                !scheduledRound.payoutExecuted &&
                scheduledRound.status != RoundStatus.SKIPPED_EXPELLED
            ) {
                count += 1;
            }
        }
    }

    /**
     * @dev Returns the derived count of strictly future, non-expelled contribution rounds.
     *      This is intentionally separate from `activeMemberCount`.
     */
    function _remainingContributionRounds(uint8 roundIndex) internal view returns (uint8 count) {
        for (uint8 i = uint8(roundIndex + 1); i < memberCount; ++i) {
            if (!isExpelled[_payoutOrder[i]]) {
                count += 1;
            }
        }
    }

    /**
     * @dev Advances after a settled slot or an already-unwound expelled-recipient slot.
     *      A skipped current slot must have no remaining pot or shortfall; this helper does not
     *      perform financial allocation or alter member counts.
     */
    function _advanceRoundSchedule(uint8 roundIndex) internal {
        if (roundIndex != currentRoundIndex) revert InvalidState();

        Round storage processedRound = rounds[roundIndex];
        if (processedRound.status == RoundStatus.SETTLED) {
            if (isExpelled[processedRound.recipient]) revert InvalidState();
        } else if (
            processedRound.status == RoundStatus.DEFAULT_RESOLUTION &&
            isExpelled[processedRound.recipient] &&
            !processedRound.payoutExecuted &&
            processedRound.pot == 0 &&
            processedRound.shortfall == 0 &&
            _roundSourcesCleared(roundIndex)
        ) {
            processedRound.status = RoundStatus.SKIPPED_EXPELLED;
        } else {
            revert InvalidState();
        }

        (bool found, uint8 nextRoundIndex) = _findNextEligibleScheduledRound(roundIndex);
        if (found) {
            Round storage nextRound = rounds[nextRoundIndex];
            currentRoundIndex = nextRoundIndex;
            status = CommitteeStatus.ACTIVE;
            nextRound.status = RoundStatus.ACTIVE;
            nextRound.startedAt = block.timestamp;
            nextRound.deadline = block.timestamp + roundDuration;
            return;
        }

        if (_remainingPayoutSlots(uint8(roundIndex + 1)) != 0) revert InvalidState();
        currentRoundIndex = memberCount - 1;
        status = CommitteeStatus.COMPLETED;
    }

    /**
     * @dev Finds the next pending eligible slot, marking only future slots whose own recipient
     *      has been expelled. Previously settled and skipped rounds are left unchanged.
     */
    function _findNextEligibleScheduledRound(
        uint8 afterRoundIndex
    ) internal returns (bool found, uint8 nextRoundIndex) {
        for (uint8 i = uint8(afterRoundIndex + 1); i < memberCount; ++i) {
            Round storage candidate = rounds[i];
            if (candidate.status == RoundStatus.SKIPPED_EXPELLED) continue;
            if (candidate.status != RoundStatus.PENDING) revert InvalidState();

            if (isExpelled[candidate.recipient]) {
                candidate.status = RoundStatus.SKIPPED_EXPELLED;
                continue;
            }

            return (true, i);
        }

        return (false, 0);
    }

    function _roundSourcesCleared(uint8 roundIndex) internal view returns (bool) {
        for (uint8 i = 0; i < memberCount; ++i) {
            address member = _payoutOrder[i];
            if (
                unallocatedCash[roundIndex][member] != 0 ||
                unallocatedMemberCure[roundIndex][member] != 0 ||
                unallocatedSponsorCure[roundIndex][member] != 0 ||
                unallocatedSlashedCollateral[roundIndex][member] != 0
            ) {
                return false;
            }
        }

        return true;
    }

    /**
     * @notice Claims credited payout liability for the caller.
     * @dev Auto-finalizes a ready round, but settlement itself never performs a transfer.
     */
    function claimPayout() external nonReentrant {
        uint8 roundIndex = currentRoundIndex;
        bool justSettled;

        if (
            status == CommitteeStatus.ACTIVE &&
            rounds[roundIndex].status == RoundStatus.ACTIVE &&
            !rounds[roundIndex].payoutExecuted &&
            rounds[roundIndex].paidCount == activeMemberCount &&
            rounds[roundIndex].shortfall == 0
        ) {
            _finalizeRoundPayout(roundIndex);
            justSettled = true;
        }

        uint256 amount = claimablePayout[msg.sender];
        if (amount == 0) {
            if (!justSettled) revert NothingToWithdraw();
            return;
        }

        claimablePayout[msg.sender] = 0;
        totalTrackedLiability -= amount;
        token.safeTransfer(msg.sender, amount);
        emit PayoutClaimed(msg.sender, amount);
    }

    /**
     * @notice Withdraws all unlocked exit balances in terminal states (COMPLETED, DISSOLVED, CANCELLED).
     * @dev Non-depositors and already-withdrawn callers revert with `NothingToWithdraw()`.
     */
    function withdrawExitBalances() external nonReentrant {
        if (
            status != CommitteeStatus.CANCELLED &&
            status != CommitteeStatus.COMPLETED &&
            status != CommitteeStatus.DISSOLVED
        ) {
            revert InvalidState();
        }

        uint256 collateralRefund = (isMember[msg.sender] &&
            !isExpelled[msg.sender] &&
            !isDefaulted[msg.sender])
            ? lockedCollateral[msg.sender]
            : 0;
        uint256 refund = refundableBalance[msg.sender];
        uint256 payout = claimablePayout[msg.sender];
        uint256 total = collateralRefund + refund + payout;

        if (total == 0) revert NothingToWithdraw();

        if (collateralRefund > 0) {
            lockedCollateral[msg.sender] = 0;
        }
        if (refund > 0) {
            refundableBalance[msg.sender] = 0;
        }
        if (payout > 0) {
            claimablePayout[msg.sender] = 0;
        }
        totalTrackedLiability -= total;

        token.safeTransfer(msg.sender, total);
        emit ExitBalanceWithdrawn(msg.sender, total);
    }

    /**
     * @notice Returns unsolicited ERC-20 token balance above `totalTrackedLiability`.
     */
    function untrackedSurplus() external view returns (uint256) {
        uint256 bal = token.balanceOf(address(this));
        return bal > totalTrackedLiability ? bal - totalTrackedLiability : 0;
    }

    /**
     * @notice Canonical summary view for the Financial Health Engine and Indexer Worker.
     */
    function getCommitteeSummary()
        external
        view
        returns (
            CommitteeStatus committeeStatus,
            uint256 contribution,
            uint256 collateral,
            uint8 totalMembers,
            uint8 currentActiveMembers,
            uint8 roundIdx,
            uint256 fundingStart,
            uint256 fundingEnd,
            uint256 roundDur,
            uint256 resolutionDur,
            uint256 proposalId,
            address[] memory payoutOrder_
        )
    {
        return (
            status,
            contributionAmount,
            collateralAmount,
            memberCount,
            activeMemberCount,
            currentRoundIndex,
            fundingStartedAt,
            fundingDeadline,
            roundDuration,
            resolutionDuration,
            resolutionProposalId,
            _payoutOrder
        );
    }

    /**
     * @notice Canonical per-member state arrays ordered by `payoutOrder`.
     */
    function getAllMembersState()
        external
        view
        returns (
            address[] memory members,
            uint256[] memory lockedCollaterals,
            uint256[] memory claimablePayouts,
            uint256[] memory refundableBalances,
            uint256[] memory defaultCounts,
            bool[] memory defaultedFlags,
            bool[] memory expelledFlags,
            bool[] memory receivedPayoutFlags,
            bool[] memory depositedFlags
        )
    {
        uint256 len = _payoutOrder.length;
        members = new address[](len);
        lockedCollaterals = new uint256[](len);
        claimablePayouts = new uint256[](len);
        refundableBalances = new uint256[](len);
        defaultCounts = new uint256[](len);
        defaultedFlags = new bool[](len);
        expelledFlags = new bool[](len);
        receivedPayoutFlags = new bool[](len);
        depositedFlags = new bool[](len);

        for (uint256 i = 0; i < len; ++i) {
            address m = _payoutOrder[i];
            members[i] = m;
            lockedCollaterals[i] = lockedCollateral[m];
            claimablePayouts[i] = claimablePayout[m];
            refundableBalances[i] = refundableBalance[m];
            defaultCounts[i] = defaultCount[m];
            defaultedFlags[i] = isDefaulted[m];
            expelledFlags[i] = isExpelled[m];
            receivedPayoutFlags[i] = hasReceivedPayout[m];
            depositedFlags[i] = collateralDeposited[m];
        }
    }

    /**
     * @notice Canonical per-round state view aligned with `payoutOrder`.
     */
    function getRoundState(
        uint8 roundIndex
    )
        external
        view
        returns (
            RoundStatus roundStatus,
            address recipient,
            uint256 deadline,
            uint256 resolutionDeadline,
            uint256 pot,
            uint256 shortfall,
            bool payoutExecuted,
            uint8 settledMemberCount,
            bool[] memory obligationSatisfiedFlags,
            uint256[] memory memberShortfalls
        )
    {
        if (roundIndex >= memberCount) revert InvalidRoundIndex();

        Round storage r = rounds[roundIndex];
        roundStatus = r.status;
        recipient = r.recipient;
        deadline = r.deadline;
        resolutionDeadline = r.resolutionDeadline;
        pot = r.pot;
        shortfall = r.shortfall;
        payoutExecuted = r.payoutExecuted;
        settledMemberCount = r.settledMemberCount;

        obligationSatisfiedFlags = new bool[](_payoutOrder.length);
        memberShortfalls = new uint256[](_payoutOrder.length);

        for (uint256 i = 0; i < _payoutOrder.length; ++i) {
            obligationSatisfiedFlags[i] = hasContributed[roundIndex][_payoutOrder[i]];
            memberShortfalls[i] = memberShortfallOwed[roundIndex][_payoutOrder[i]];
        }
    }

    /**
     * @notice Canonical resolution proposal view.
     */
    function getResolutionProposalState(
        uint256 proposalId
    )
        external
        view
        returns (
            uint8 roundIndex,
            uint8 eligibleVoterCount,
            uint8 yesVotes,
            uint8 noVotes,
            address recipient,
            bool recipientIsEligible,
            bool recipientVotedYes,
            bool curedRecipientConfirmed,
            bool partialSettlementBlocked,
            bool proposalExecuted,
            uint256 resolutionDeadline
        )
    {
        ResolutionProposal storage p = proposals[proposalId];
        return (
            p.roundIndex,
            p.eligibleVoterCount,
            p.yesVotes,
            p.noVotes,
            p.recipient,
            p.recipientIsEligible,
            p.recipientVotedYes,
            p.curedRecipientConfirmed,
            p.partialSettlementBlocked,
            p.proposalExecuted,
            p.resolutionDeadline
        );
    }

    /**
     * @notice Canonical per-member resolution voting state view.
     */
    function getResolutionMemberState(
        uint256 proposalId,
        address member
    ) external view returns (bool isEligibleVoter, bool memberHasVoted, bool support) {
        return (
            snapshotEligibleVoter[proposalId][member],
            hasVoted[proposalId][member],
            votedSupport[proposalId][member]
        );
    }
}
