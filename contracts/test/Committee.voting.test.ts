import { expect } from "chai";
import { ethers } from "hardhat";
import { mine, setStorageAt, time } from "@nomicfoundation/hardhat-network-helpers";
import { Committee, MockUSDC } from "../typechain-types";

describe("Committee (Phase 1.6 Checkpoint 2: Partial-Settlement Voting)", function () {
  const CONTRIBUTION = 100_000_000n;
  const ROUND_DURATION = 86400;
  const RESOLUTION_DURATION = 43200;
  const PROPOSALS_STORAGE_SLOT = 21n;
  const PROPOSAL_BLOCKED_MASK = 1n << 216n;
  const PROPOSAL_EXECUTED_MASK = 1n << 224n;

  async function deployCommittee(payoutOrderIndexes = [0, 1, 2, 3]) {
    const signers = await ethers.getSigners();
    const members = signers.slice(1, 5);
    const outsider = signers[5];
    const payoutOrder = payoutOrderIndexes.map((index) => members[index].address);

    const MockUSDCFactory = await ethers.getContractFactory("MockUSDC");
    const mockUsdc = (await MockUSDCFactory.deploy()) as unknown as MockUSDC;
    await mockUsdc.waitForDeployment();

    for (const signer of [...members, outsider]) {
      await mockUsdc.connect(signer).faucet();
    }

    const CommitteeFactory = await ethers.getContractFactory("Committee");
    const committee = (await CommitteeFactory.deploy(
      await mockUsdc.getAddress(),
      members[0].address,
      members.map((member) => member.address),
      payoutOrder,
      CONTRIBUTION,
      CONTRIBUTION,
      3600,
      ROUND_DURATION,
      RESOLUTION_DURATION,
    )) as unknown as Committee;
    await committee.waitForDeployment();

    const committeeAddress = await committee.getAddress();
    for (const member of members) {
      await mockUsdc.connect(member).approve(committeeAddress, CONTRIBUTION);
      await committee.connect(member).depositCollateral();
    }

    return { committee, mockUsdc, committeeAddress, members, outsider, payoutOrder };
  }

  async function contribute(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    indexes: number[],
  ) {
    for (const index of indexes) {
      const member = fixture.members[index];
      await fixture.mockUsdc.connect(member).approve(fixture.committeeAddress, CONTRIBUTION);
      await fixture.committee.connect(member).contribute();
    }
  }

  async function settleAfterDeadline(fixture: Awaited<ReturnType<typeof deployCommittee>>) {
    const round = await fixture.committee.rounds(await fixture.committee.currentRoundIndex());
    await time.setNextBlockTimestamp(round.deadline + 1n);
    await fixture.committee.connect(fixture.outsider).settleRound();
  }

  async function setupPaused(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    defaultIndexes: number[],
  ) {
    const payers = fixture.members
      .map((_, index) => index)
      .filter((index) => !defaultIndexes.includes(index));

    await contribute(fixture, payers);
    await settleAfterDeadline(fixture);
    await contribute(fixture, payers);
    await settleAfterDeadline(fixture);
  }

  async function expectNoPartialExecution(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    roundIndex = 1,
  ) {
    const round = await fixture.committee.rounds(roundIndex);
    const proposal = await fixture.committee.proposals(
      await fixture.committee.resolutionProposalId(),
    );
    expect(await fixture.committee.status()).to.equal(2); // PAUSED_DEFAULT
    expect(round.status).to.equal(2); // DEFAULT_RESOLUTION
    expect(round.payoutExecuted).to.equal(false);
    expect(await fixture.committee.currentRoundIndex()).to.equal(roundIndex);
    expect(proposal.proposalExecuted).to.equal(false);
    expect(await fixture.committee.claimablePayout(fixture.payoutOrder[roundIndex])).to.equal(0n);
  }

  async function setProposalFlag(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    proposalId: bigint,
    flagMask: bigint,
  ) {
    const encodedSlot = ethers.AbiCoder.defaultAbiCoder().encode(
      ["uint256", "uint256"],
      [proposalId, PROPOSALS_STORAGE_SLOT],
    );
    const proposalSlot = BigInt(ethers.keccak256(encodedSlot));
    const packedProposal = BigInt(
      await ethers.provider.getStorage(fixture.committeeAddress, proposalSlot),
    );

    await setStorageAt(
      fixture.committeeAddress,
      ethers.toBeHex(proposalSlot, 32),
      ethers.toBeHex(packedProposal | flagMask, 32),
    );
  }

  it("restricts votes to the immutable snapshot and prevents duplicate or changed votes", async function () {
    const fixture = await deployCommittee();
    await setupPaused(fixture, [3]);
    const proposalId = await fixture.committee.resolutionProposalId();

    expect((await fixture.committee.proposals(proposalId)).eligibleVoterCount).to.equal(3);
    await expect(
      fixture.committee.connect(fixture.outsider).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "Unauthorized");
    await expect(
      fixture.committee.connect(fixture.members[3]).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "Unauthorized");

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(true);
    await expect(
      fixture.committee.connect(fixture.members[0]).votePartialSettlement(false),
    ).to.be.revertedWithCustomError(fixture.committee, "AlreadyVoted");

    const voterState = await fixture.committee.getResolutionMemberState(
      proposalId,
      fixture.members[0].address,
    );
    expect(voterState.isEligibleVoter).to.equal(true);
    expect(voterState.memberHasVoted).to.equal(true);
    expect(voterState.support).to.equal(true);
    const proposal = await fixture.committee.proposals(proposalId);
    expect(proposal.yesVotes).to.equal(1);
    expect(proposal.noVotes).to.equal(0);
    await expectNoPartialExecution(fixture);
  });

  it("requires strict majority and recipient YES before executing partial settlement", async function () {
    const fixture = await deployCommittee();
    await setupPaused(fixture, [3]);
    const proposalId = await fixture.committee.resolutionProposalId();
    const liabilityBefore = await fixture.committee.totalTrackedLiability();
    const balanceBefore = await fixture.mockUsdc.balanceOf(fixture.committeeAddress);

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(true);
    await fixture.committee.connect(fixture.members[2]).votePartialSettlement(true);

    let proposal = await fixture.committee.proposals(proposalId);
    expect(proposal.yesVotes).to.equal(2);
    expect(proposal.eligibleVoterCount).to.equal(3);
    expect(proposal.recipientVotedYes).to.equal(false);
    expect(proposal.proposalExecuted).to.equal(false);
    await expectNoPartialExecution(fixture);

    await expect(fixture.committee.connect(fixture.members[1]).votePartialSettlement(true))
      .to.emit(fixture.committee, "MemberExpelled")
      .withArgs(1, fixture.members[3].address, proposalId)
      .and.to.emit(fixture.committee, "PartialSettlementExecuted")
      .withArgs(1, proposalId, fixture.members[1].address, 1);

    proposal = await fixture.committee.proposals(proposalId);
    expect(proposal.yesVotes).to.equal(3);
    expect(proposal.recipientVotedYes).to.equal(true);
    expect(proposal.proposalExecuted).to.equal(true);
    expect((await fixture.committee.rounds(1)).pot).to.equal(0n);
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBefore);
    expect(await fixture.mockUsdc.balanceOf(fixture.committeeAddress)).to.equal(balanceBefore);
  });

  it("does not let a non-recipient NO vote veto an otherwise approved proposal", async function () {
    const fixture = await deployCommittee();
    await setupPaused(fixture, [3]);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(false);
    let proposal = await fixture.committee.proposals(proposalId);
    expect(proposal.noVotes).to.equal(1);
    expect(proposal.partialSettlementBlocked).to.equal(false);

    await fixture.committee.connect(fixture.members[2]).votePartialSettlement(true);
    await expect(fixture.committee.connect(fixture.members[1]).votePartialSettlement(true))
      .to.emit(fixture.committee, "PartialSettlementExecuted")
      .withArgs(1, proposalId, fixture.members[1].address, 1);

    proposal = await fixture.committee.proposals(proposalId);
    expect(proposal.yesVotes).to.equal(2);
    expect(proposal.recipientVotedYes).to.equal(true);
    expect(proposal.partialSettlementBlocked).to.equal(false);
    expect(proposal.proposalExecuted).to.equal(true);
    expect((await fixture.committee.rounds(1)).status).to.equal(3); // SETTLED
  });

  it("lets only the non-defaulting recipient veto and keeps normal cure settlement available", async function () {
    const fixture = await deployCommittee();
    const defaulter = fixture.members[3];
    await setupPaused(fixture, [3]);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(false);
    await expect(fixture.committee.connect(fixture.members[1]).votePartialSettlement(false))
      .to.emit(fixture.committee, "PartialSettlementRejected")
      .withArgs(1, proposalId, fixture.members[1].address);

    expect((await fixture.committee.proposals(proposalId)).partialSettlementBlocked).to.equal(true);
    await expect(
      fixture.committee.connect(fixture.members[2]).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "PartialSettlementIsBlocked");

    await fixture.mockUsdc.connect(defaulter).approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee.connect(defaulter).cureDefault(defaulter.address, CONTRIBUTION);
    expect(await fixture.committee.status()).to.equal(1); // ACTIVE after full cure
    await fixture.committee.settleRound();
    expect((await fixture.committee.rounds(1)).status).to.equal(3); // SETTLED
    expect(await fixture.committee.claimablePayout(fixture.members[1].address)).to.equal(
      4n * CONTRIBUTION,
    );
    expect(await fixture.committee.currentRoundIndex()).to.equal(2);
  });

  it("excludes a defaulting recipient and records majority without attempting expulsion", async function () {
    const fixture = await deployCommittee([0, 2, 1, 3]);
    await setupPaused(fixture, [2, 3]);
    const recipient = fixture.members[2];
    const proposalId = await fixture.committee.resolutionProposalId();
    const proposalBefore = await fixture.committee.proposals(proposalId);
    const roundBefore = await fixture.committee.rounds(1);

    expect(proposalBefore.recipient).to.equal(recipient.address);
    expect(proposalBefore.recipientIsEligible).to.equal(false);
    expect(proposalBefore.eligibleVoterCount).to.equal(2);
    expect(await fixture.committee.snapshotEligibleVoter(proposalId, recipient.address)).to.equal(
      false,
    );
    await expect(
      fixture.committee.connect(recipient).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "Unauthorized");

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(true);
    await fixture.committee.connect(fixture.members[1]).votePartialSettlement(true);

    const proposalAfter = await fixture.committee.proposals(proposalId);
    expect(proposalAfter.yesVotes).to.equal(2);
    expect(proposalAfter.recipientVotedYes).to.equal(false); // Consent waived while still defaulted.
    expect(proposalAfter.proposalExecuted).to.equal(false);
    expect((await fixture.committee.rounds(1)).pot).to.equal(roundBefore.pot);
    expect(await fixture.committee.isExpelled(recipient.address)).to.equal(false);
    await expectNoPartialExecution(fixture);
  });

  it("keeps a cured recipient outside the snapshot and allows rejection before majority", async function () {
    const fixture = await deployCommittee([0, 2, 1, 3]);
    const curedRecipient = fixture.members[2];
    const remainingDefaulter = fixture.members[3];
    await setupPaused(fixture, [2, 3]);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.mockUsdc.connect(curedRecipient).approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee
      .connect(curedRecipient)
      .cureDefault(curedRecipient.address, CONTRIBUTION);

    const proposalAfterCure = await fixture.committee.proposals(proposalId);
    expect(proposalAfterCure.eligibleVoterCount).to.equal(2);
    expect(
      await fixture.committee.snapshotEligibleVoter(proposalId, curedRecipient.address),
    ).to.equal(false);
    await expect(
      fixture.committee.connect(curedRecipient).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "Unauthorized");

    await expect(fixture.committee.connect(curedRecipient).rejectCuredRecipientPartialSettlement())
      .to.emit(fixture.committee, "PartialSettlementRejected")
      .withArgs(1, proposalId, curedRecipient.address);
    expect((await fixture.committee.proposals(proposalId)).partialSettlementBlocked).to.equal(true);
    expect((await fixture.committee.proposals(proposalId)).yesVotes).to.equal(0);

    await expect(
      fixture.committee.connect(fixture.members[0]).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "PartialSettlementIsBlocked");

    await fixture.mockUsdc.connect(curedRecipient).approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee
      .connect(curedRecipient)
      .cureDefault(remainingDefaulter.address, CONTRIBUTION);
    expect(await fixture.committee.status()).to.equal(1); // Cure remains available after rejection.
    await fixture.committee.settleRound();
    expect((await fixture.committee.rounds(1)).status).to.equal(3); // Normal full-pot settlement.
    expect(await fixture.committee.claimablePayout(curedRecipient.address)).to.equal(
      3n * CONTRIBUTION,
    );
  });

  it("checks cured-recipient confirmation and fails safely without partial-settlement execution", async function () {
    const fixture = await deployCommittee([0, 2, 1, 3]);
    const curedRecipient = fixture.members[2];
    await setupPaused(fixture, [2, 3]);
    const proposalId = await fixture.committee.resolutionProposalId();
    const round = await fixture.committee.rounds(1);
    const potBefore = round.pot;

    await fixture.mockUsdc.connect(curedRecipient).approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee
      .connect(curedRecipient)
      .cureDefault(curedRecipient.address, CONTRIBUTION);

    await expect(
      fixture.committee.connect(fixture.outsider).confirmCuredRecipientPartialSettlement(),
    ).to.be.revertedWithCustomError(fixture.committee, "Unauthorized");
    await expect(
      fixture.committee.connect(curedRecipient).confirmCuredRecipientPartialSettlement(),
    ).to.be.revertedWithCustomError(fixture.committee, "StrictMajorityNotReached");

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(true);
    await expect(fixture.committee.connect(fixture.members[1]).votePartialSettlement(true))
      .to.emit(fixture.committee, "CuredRecipientApprovalPending")
      .withArgs(1, proposalId, curedRecipient.address);
    expect((await fixture.committee.proposals(proposalId)).eligibleVoterCount).to.equal(2);

    await time.setNextBlockTimestamp(round.resolutionDeadline);
    await mine();
    await expect(
      fixture.committee.connect(curedRecipient).confirmCuredRecipientPartialSettlement(),
    ).to.be.revertedWithCustomError(fixture.committee, "PartialSettlementExecutionUnavailable");
    await time.setNextBlockTimestamp(round.resolutionDeadline + 1n);
    await mine();
    await expect(
      fixture.committee.connect(curedRecipient).confirmCuredRecipientPartialSettlement(),
    ).to.be.revertedWithCustomError(fixture.committee, "DeadlineExpired");

    expect((await fixture.committee.rounds(1)).pot).to.equal(potBefore + CONTRIBUTION);
    expect((await fixture.committee.proposals(proposalId)).curedRecipientConfirmed).to.equal(false);
    await expectNoPartialExecution(fixture);
  });

  it("announces recipient approval when majority predates the recipient's full cure", async function () {
    const fixture = await deployCommittee([0, 2, 1, 3]);
    const recipient = fixture.members[2];
    const remainingDefaulter = fixture.members[3];
    await setupPaused(fixture, [2, 3]);
    const proposalId = await fixture.committee.resolutionProposalId();
    const proposalBeforeVotes = await fixture.committee.proposals(proposalId);

    expect(proposalBeforeVotes.eligibleVoterCount).to.equal(2);
    expect(proposalBeforeVotes.recipientIsEligible).to.equal(false);

    await expect(
      fixture.committee.connect(fixture.members[0]).votePartialSettlement(true),
    ).to.not.emit(fixture.committee, "CuredRecipientApprovalPending");
    await expect(
      fixture.committee.connect(fixture.members[1]).votePartialSettlement(true),
    ).to.not.emit(fixture.committee, "CuredRecipientApprovalPending");
    expect((await fixture.committee.proposals(proposalId)).yesVotes).to.equal(2);
    expect(await fixture.committee.isDefaulted(recipient.address)).to.equal(true);

    const snapshotCountBeforeCure = (await fixture.committee.proposals(proposalId))
      .eligibleVoterCount;
    await fixture.mockUsdc.connect(recipient).approve(fixture.committeeAddress, CONTRIBUTION);
    await expect(fixture.committee.connect(recipient).cureDefault(recipient.address, CONTRIBUTION))
      .to.emit(fixture.committee, "CuredRecipientApprovalPending")
      .withArgs(1, proposalId, recipient.address);

    const proposalAfterCure = await fixture.committee.proposals(proposalId);
    expect(proposalAfterCure.eligibleVoterCount).to.equal(snapshotCountBeforeCure);
    expect(proposalAfterCure.recipientIsEligible).to.equal(false);
    expect(proposalAfterCure.recipientVotedYes).to.equal(false);
    expect(proposalAfterCure.curedRecipientConfirmed).to.equal(false);
    expect(proposalAfterCure.proposalExecuted).to.equal(false);
    expect(await fixture.committee.snapshotEligibleVoter(proposalId, recipient.address)).to.equal(
      false,
    );
    expect(
      await fixture.committee.snapshotEligibleVoter(proposalId, fixture.members[0].address),
    ).to.equal(true);
    expect(
      await fixture.committee.snapshotEligibleVoter(proposalId, fixture.members[1].address),
    ).to.equal(true);
    expect(await fixture.committee.isDefaulted(remainingDefaulter.address)).to.equal(true);
    await expect(
      fixture.committee.connect(recipient).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "Unauthorized");

    const roundBeforeConfirmation = await fixture.committee.rounds(1);
    const liabilityBeforeConfirmation = await fixture.committee.totalTrackedLiability();
    const balanceBeforeConfirmation = await fixture.mockUsdc.balanceOf(fixture.committeeAddress);
    await expect(
      fixture.committee.connect(recipient).confirmCuredRecipientPartialSettlement(),
    ).to.be.revertedWithCustomError(fixture.committee, "PartialSettlementExecutionUnavailable");
    expect((await fixture.committee.rounds(1)).pot).to.equal(roundBeforeConfirmation.pot);
    expect((await fixture.committee.rounds(1)).shortfall).to.equal(
      roundBeforeConfirmation.shortfall,
    );
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBeforeConfirmation);
    expect(await fixture.mockUsdc.balanceOf(fixture.committeeAddress)).to.equal(
      balanceBeforeConfirmation,
    );
    await expectNoPartialExecution(fixture);
  });

  it("does not announce approval when the proposal is blocked before recipient cure", async function () {
    const fixture = await deployCommittee([0, 2, 1, 3]);
    const recipient = fixture.members[2];
    await setupPaused(fixture, [2, 3]);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(true);
    await fixture.committee.connect(fixture.members[1]).votePartialSettlement(true);
    await setProposalFlag(fixture, proposalId, PROPOSAL_BLOCKED_MASK);

    await fixture.mockUsdc.connect(recipient).approve(fixture.committeeAddress, CONTRIBUTION);
    await expect(
      fixture.committee.connect(recipient).cureDefault(recipient.address, CONTRIBUTION),
    ).to.not.emit(fixture.committee, "CuredRecipientApprovalPending");

    expect((await fixture.committee.proposals(proposalId)).partialSettlementBlocked).to.equal(true);
    expect(await fixture.committee.isDefaulted(recipient.address)).to.equal(false);
    expect((await fixture.committee.rounds(1)).shortfall).to.equal(CONTRIBUTION);
  });

  it("does not announce approval when the proposal was already executed", async function () {
    const fixture = await deployCommittee([0, 2, 1, 3]);
    const recipient = fixture.members[2];
    await setupPaused(fixture, [2, 3]);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(true);
    await fixture.committee.connect(fixture.members[1]).votePartialSettlement(true);
    await setProposalFlag(fixture, proposalId, PROPOSAL_EXECUTED_MASK);

    await fixture.mockUsdc.connect(recipient).approve(fixture.committeeAddress, CONTRIBUTION);
    await expect(
      fixture.committee.connect(recipient).cureDefault(recipient.address, CONTRIBUTION),
    ).to.not.emit(fixture.committee, "CuredRecipientApprovalPending");

    expect((await fixture.committee.proposals(proposalId)).proposalExecuted).to.equal(true);
    expect(await fixture.committee.isDefaulted(recipient.address)).to.equal(false);
    expect((await fixture.committee.rounds(1)).shortfall).to.equal(CONTRIBUTION);
  });

  it("preserves normal final-cure resumption without a pending-approval event", async function () {
    const fixture = await deployCommittee([0, 2, 1, 3]);
    const recipient = fixture.members[2];
    await setupPaused(fixture, [2]);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(true);
    await fixture.committee.connect(fixture.members[1]).votePartialSettlement(true);
    await fixture.mockUsdc.connect(recipient).approve(fixture.committeeAddress, CONTRIBUTION);

    await expect(fixture.committee.connect(recipient).cureDefault(recipient.address, CONTRIBUTION))
      .to.emit(fixture.committee, "CommitteeResumed")
      .withArgs(1, proposalId)
      .and.to.not.emit(fixture.committee, "CuredRecipientApprovalPending");

    expect(await fixture.committee.status()).to.equal(1); // ACTIVE
    expect((await fixture.committee.rounds(1)).shortfall).to.equal(0n);
    expect((await fixture.committee.proposals(proposalId)).partialSettlementBlocked).to.equal(
      false,
    );
  });

  it("allows voting exactly at the resolution deadline and rejects it one second later", async function () {
    const fixture = await deployCommittee();
    await setupPaused(fixture, [3]);
    const round = await fixture.committee.rounds(1);

    await time.setNextBlockTimestamp(round.resolutionDeadline);
    await fixture.committee.connect(fixture.members[0]).votePartialSettlement(true);

    await time.setNextBlockTimestamp(round.resolutionDeadline + 1n);
    await expect(
      fixture.committee.connect(fixture.members[2]).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "DeadlineExpired");
    expect((await fixture.committee.proposals(1)).yesVotes).to.equal(1);
  });

  it("rejects all proposal actions after the execution guard is set", async function () {
    const fixture = await deployCommittee();
    await setupPaused(fixture, [3]);
    const proposalId = await fixture.committee.resolutionProposalId();
    await setProposalFlag(fixture, proposalId, PROPOSAL_EXECUTED_MASK);

    expect((await fixture.committee.proposals(proposalId)).proposalExecuted).to.equal(true);
    await expect(
      fixture.committee.connect(fixture.members[0]).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "ProposalAlreadyExecuted");
    await expect(
      fixture.committee.connect(fixture.members[1]).rejectCuredRecipientPartialSettlement(),
    ).to.be.revertedWithCustomError(fixture.committee, "ProposalAlreadyExecuted");
    await expect(
      fixture.committee.connect(fixture.members[1]).confirmCuredRecipientPartialSettlement(),
    ).to.be.revertedWithCustomError(fixture.committee, "ProposalAlreadyExecuted");
  });
});
