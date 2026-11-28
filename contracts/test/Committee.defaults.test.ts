import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { Committee, MockUSDC } from "../typechain-types";

describe("Committee (Phase 1.4 Default Detection & Pause)", function () {
  const CONTRIBUTION = 100_000_000n;
  const ROUND_DURATION = 86400;
  const RESOLUTION_DURATION = 43200;

  async function deployCommittee(
    memberCount = 3,
    collateralAmount = CONTRIBUTION,
    payoutOrderIndexes?: number[],
  ) {
    const signers = await ethers.getSigners();
    const members = signers.slice(1, memberCount + 1);
    const outsider = signers[memberCount + 1];
    const payoutOrder = (payoutOrderIndexes ?? members.map((_, index) => index)).map(
      (index) => members[index].address,
    );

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
      collateralAmount,
      3600,
      ROUND_DURATION,
      RESOLUTION_DURATION,
    )) as unknown as Committee;
    await committee.waitForDeployment();

    const committeeAddress = await committee.getAddress();
    for (const signer of members) {
      await mockUsdc.connect(signer).approve(committeeAddress, collateralAmount);
      await committee.connect(signer).depositCollateral();
    }

    return { mockUsdc, committee, committeeAddress, members, outsider, payoutOrder };
  }

  async function contribute(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    memberIndexes: number[],
  ) {
    for (const index of memberIndexes) {
      const member = fixture.members[index];
      await fixture.mockUsdc.connect(member).approve(fixture.committeeAddress, CONTRIBUTION);
      await fixture.committee.connect(member).contribute();
    }
  }

  async function settleAfterDeadline(fixture: Awaited<ReturnType<typeof deployCommittee>>) {
    const round = await fixture.committee.rounds(await fixture.committee.currentRoundIndex());
    await time.setNextBlockTimestamp(round.deadline + 1n);
    return fixture.committee.connect(fixture.outsider).settleRound();
  }

  async function expectRoundLedgerReconciles(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    roundIndex: number,
  ) {
    const round = await fixture.committee.rounds(roundIndex);
    let subLedgerTotal = 0n;

    for (const member of fixture.members) {
      subLedgerTotal += await fixture.committee.unallocatedCash(roundIndex, member.address);
      subLedgerTotal += await fixture.committee.unallocatedMemberCure(roundIndex, member.address);
      subLedgerTotal += await fixture.committee.unallocatedSponsorCure(roundIndex, member.address);
      subLedgerTotal += await fixture.committee.unallocatedSlashedCollateral(
        roundIndex,
        member.address,
      );
    }

    expect(round.pot).to.equal(subLedgerTotal);
  }

  async function expectFinancialInvariant(fixture: Awaited<ReturnType<typeof deployCommittee>>) {
    let ledgerTotal = 0n;
    const roundCount = Number(await fixture.committee.memberCount());

    for (const member of fixture.members) {
      ledgerTotal += await fixture.committee.lockedCollateral(member.address);
      ledgerTotal += await fixture.committee.claimablePayout(member.address);
      ledgerTotal += await fixture.committee.refundableBalance(member.address);
    }
    for (let roundIndex = 0; roundIndex < roundCount; roundIndex++) {
      ledgerTotal += (await fixture.committee.rounds(roundIndex)).pot;
      await expectRoundLedgerReconciles(fixture, roundIndex);
    }

    const trackedLiability = await fixture.committee.totalTrackedLiability();
    const tokenBalance = await fixture.mockUsdc.balanceOf(fixture.committeeAddress);
    expect(ledgerTotal).to.equal(trackedLiability);
    expect(tokenBalance).to.be.greaterThanOrEqual(trackedLiability);
  }

  async function expectRoundSourcesCleared(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    roundIndex: number,
  ) {
    for (const member of fixture.members) {
      expect(await fixture.committee.unallocatedCash(roundIndex, member.address)).to.equal(0n);
      expect(await fixture.committee.unallocatedMemberCure(roundIndex, member.address)).to.equal(
        0n,
      );
      expect(await fixture.committee.unallocatedSponsorCure(roundIndex, member.address)).to.equal(
        0n,
      );
      expect(
        await fixture.committee.unallocatedSlashedCollateral(roundIndex, member.address),
      ).to.equal(0n);
    }
  }

  it("does not settle an incomplete round before its deadline", async function () {
    const fixture = await deployCommittee();
    await contribute(fixture, [0]);
    const liabilityBefore = await fixture.committee.totalTrackedLiability();

    await expect(
      fixture.committee.connect(fixture.outsider).settleRound(),
    ).to.be.revertedWithCustomError(fixture.committee, "ContributionsIncomplete");

    expect(await fixture.committee.status()).to.equal(1); // ACTIVE
    expect((await fixture.committee.rounds(0)).status).to.equal(1); // ACTIVE
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBefore);
    await expectFinancialInvariant(fixture);
  });

  it("does not settle an incomplete round at exactly its deadline", async function () {
    const fixture = await deployCommittee();
    await contribute(fixture, [0]);
    const round = await fixture.committee.rounds(0);

    await time.setNextBlockTimestamp(round.deadline);
    await expect(
      fixture.committee.connect(fixture.outsider).settleRound(),
    ).to.be.revertedWithCustomError(fixture.committee, "ContributionsIncomplete");

    expect(await fixture.committee.status()).to.equal(1); // ACTIVE
    expect((await fixture.committee.rounds(0)).pot).to.equal(CONTRIBUTION);
    await expectFinancialInvariant(fixture);
  });

  it("preserves normal settlement when all members contribute", async function () {
    const fixture = await deployCommittee();
    await contribute(fixture, [0, 1, 2]);
    await expectFinancialInvariant(fixture);
    const liabilityBefore = await fixture.committee.totalTrackedLiability();

    await fixture.committee.connect(fixture.outsider).settleRound();

    const round = await fixture.committee.rounds(0);
    expect(round.status).to.equal(3); // SETTLED
    expect(round.pot).to.equal(0n);
    expect(round.paidCount).to.equal(3);
    expect(await fixture.committee.claimablePayout(fixture.payoutOrder[0])).to.equal(
      3n * CONTRIBUTION,
    );
    expect(await fixture.committee.currentRoundIndex()).to.equal(1);
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBefore);
    await expectRoundSourcesCleared(fixture, 0);
    await expectFinancialInvariant(fixture);
  });

  it("fully covers an exact-C default and allocates its slash in the pot", async function () {
    const fixture = await deployCommittee(3, CONTRIBUTION);
    await contribute(fixture, [1, 2]);
    await expectFinancialInvariant(fixture);

    await settleAfterDeadline(fixture);

    const round = await fixture.committee.rounds(0);
    expect(round.status).to.equal(3); // SETTLED
    expect(round.pot).to.equal(0n);
    expect(round.shortfall).to.equal(0n);
    expect(round.paidCount).to.equal(3);
    expect(await fixture.committee.lockedCollateral(fixture.members[0].address)).to.equal(
      CONTRIBUTION,
    );
    expect(await fixture.committee.hasContributed(0, fixture.members[0].address)).to.equal(true);
    expect(await fixture.committee.defaultCount(fixture.members[0].address)).to.equal(1n);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);
    expect(await fixture.committee.claimablePayout(fixture.payoutOrder[0])).to.equal(
      2n * CONTRIBUTION,
    );
    expect(await fixture.committee.currentRoundIndex()).to.equal(1);
    await expectRoundSourcesCleared(fixture, 0);
    await expectFinancialInvariant(fixture);
  });

  it("slashes exactly C from greater collateral and replenishes the scheduled recipient", async function () {
    const fixture = await deployCommittee(3, 2n * CONTRIBUTION, [2, 0, 1]);
    await contribute(fixture, [0, 1]);
    await expectFinancialInvariant(fixture);

    await settleAfterDeadline(fixture);

    const recipient = fixture.payoutOrder[0];
    const round = await fixture.committee.rounds(0);
    expect(round.status).to.equal(3); // SETTLED
    expect(round.paidCount).to.equal(3);
    expect(await fixture.committee.defaultCount(fixture.members[2].address)).to.equal(1n);
    expect(await fixture.committee.lockedCollateral(recipient)).to.equal(2n * CONTRIBUTION);
    expect(await fixture.committee.claimablePayout(recipient)).to.equal(2n * CONTRIBUTION);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);
    await expectRoundSourcesCleared(fixture, 0);
    await expectFinancialInvariant(fixture);
  });

  it("pauses on a partial-collateral miss alongside a covered miss", async function () {
    const fixture = await deployCommittee(4, (3n * CONTRIBUTION) / 2n, [2, 3, 0, 1]);
    const [alice, bob] = fixture.members;

    await contribute(fixture, [1, 2, 3]);
    await settleAfterDeadline(fixture);
    expect(await fixture.committee.lockedCollateral(alice.address)).to.equal(CONTRIBUTION / 2n);
    await expectRoundSourcesCleared(fixture, 0);
    await expectFinancialInvariant(fixture);

    await contribute(fixture, [2, 3]);
    await expectFinancialInvariant(fixture);
    const roundOneDeadline = (await fixture.committee.rounds(1)).deadline;
    const liabilityBeforeSettlement = await fixture.committee.totalTrackedLiability();
    await time.setNextBlockTimestamp(roundOneDeadline + 1n);

    const expectedResolutionDeadline = roundOneDeadline + 1n + BigInt(RESOLUTION_DURATION);
    await expect(fixture.committee.connect(fixture.outsider).settleRound())
      .to.emit(fixture.committee, "DefaultResolutionStarted")
      .withArgs(1, 1, CONTRIBUTION / 2n, expectedResolutionDeadline, 3);

    const round = await fixture.committee.rounds(1);
    expect(await fixture.committee.status()).to.equal(2); // PAUSED_DEFAULT
    expect(round.status).to.equal(2); // DEFAULT_RESOLUTION
    expect(round.resolutionDeadline).to.equal(expectedResolutionDeadline);
    expect(round.shortfall).to.equal(CONTRIBUTION / 2n);
    expect(round.pot).to.equal((7n * CONTRIBUTION) / 2n);
    expect(round.paidCount).to.equal(3);
    expect(await fixture.committee.memberShortfallOwed(1, alice.address)).to.equal(
      CONTRIBUTION / 2n,
    );
    expect(await fixture.committee.memberShortfallOwed(1, bob.address)).to.equal(0n);
    expect(await fixture.committee.lockedCollateral(alice.address)).to.equal(0n);
    expect(await fixture.committee.lockedCollateral(bob.address)).to.equal(CONTRIBUTION / 2n);
    expect(await fixture.committee.unallocatedSlashedCollateral(1, alice.address)).to.equal(
      CONTRIBUTION / 2n,
    );
    expect(await fixture.committee.unallocatedSlashedCollateral(1, bob.address)).to.equal(
      CONTRIBUTION,
    );
    expect(await fixture.committee.isDefaulted(alice.address)).to.equal(true);
    expect(await fixture.committee.isDefaulted(bob.address)).to.equal(false);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(1n);
    expect(await fixture.committee.defaultCount(alice.address)).to.equal(1n);
    expect(await fixture.committee.defaultCount(bob.address)).to.equal(1n);
    expect(await fixture.committee.currentRoundIndex()).to.equal(1);
    expect(round.payoutExecuted).to.equal(false);
    expect(await fixture.committee.claimablePayout(fixture.payoutOrder[1])).to.equal(0n);
    expect(await fixture.committee.resolutionProposalId()).to.equal(1n);

    const proposal = await fixture.committee.proposals(1);
    expect(proposal.roundIndex).to.equal(1);
    expect(proposal.recipient).to.equal(fixture.payoutOrder[1]);
    expect(proposal.recipientIsEligible).to.equal(true);
    expect(proposal.eligibleVoterCount).to.equal(3);
    expect(proposal.resolutionDeadline).to.equal(expectedResolutionDeadline);
    expect(await fixture.committee.snapshotEligibleVoter(1, alice.address)).to.equal(false);
    expect(await fixture.committee.snapshotEligibleVoter(1, bob.address)).to.equal(true);
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBeforeSettlement);
    await expectFinancialInvariant(fixture);

    await expect(
      fixture.committee.connect(fixture.outsider).settleRound(),
    ).to.be.revertedWithCustomError(fixture.committee, "InvalidState");
    await expect(
      fixture.committee.connect(fixture.members[3]).claimPayout(),
    ).to.be.revertedWithCustomError(fixture.committee, "NothingToWithdraw");
    expect(await fixture.committee.unallocatedSlashedCollateral(1, alice.address)).to.equal(
      CONTRIBUTION / 2n,
    );
    expect(await fixture.committee.currentRoundIndex()).to.equal(1);
    await expectFinancialInvariant(fixture);
  });

  it("pauses on a zero-collateral miss without counting shortfall as pot funds", async function () {
    const fixture = await deployCommittee(4, CONTRIBUTION, [2, 3, 0, 1]);
    const [alice] = fixture.members;

    await contribute(fixture, [1, 2, 3]);
    await expectFinancialInvariant(fixture);
    await settleAfterDeadline(fixture);
    expect(await fixture.committee.lockedCollateral(alice.address)).to.equal(0n);
    await expectFinancialInvariant(fixture);

    await contribute(fixture, [1, 2, 3]);
    await expectFinancialInvariant(fixture);
    const before = await fixture.committee.totalTrackedLiability();
    await settleAfterDeadline(fixture);

    const round = await fixture.committee.rounds(1);
    expect(await fixture.committee.status()).to.equal(2); // PAUSED_DEFAULT
    expect(round.status).to.equal(2); // DEFAULT_RESOLUTION
    expect(round.shortfall).to.equal(CONTRIBUTION);
    expect(round.pot).to.equal(3n * CONTRIBUTION);
    expect(round.paidCount).to.equal(3);
    expect(await fixture.committee.memberShortfallOwed(1, alice.address)).to.equal(CONTRIBUTION);
    expect(await fixture.committee.unallocatedSlashedCollateral(1, alice.address)).to.equal(0n);
    expect(await fixture.committee.isDefaulted(alice.address)).to.equal(true);
    expect(await fixture.committee.defaultCount(alice.address)).to.equal(1n);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(1n);
    expect(await fixture.committee.totalTrackedLiability()).to.equal(before);
    await expectFinancialInvariant(fixture);
  });

  it("handles multiple covered defaults in one settlement", async function () {
    const fixture = await deployCommittee(4, CONTRIBUTION, [2, 3, 0, 1]);
    await contribute(fixture, [2, 3]);
    await expectFinancialInvariant(fixture);
    const liabilityBefore = await fixture.committee.totalTrackedLiability();

    await settleAfterDeadline(fixture);

    const round = await fixture.committee.rounds(0);
    expect(round.status).to.equal(3); // SETTLED
    expect(round.pot).to.equal(0n);
    expect(round.paidCount).to.equal(4);
    expect(await fixture.committee.defaultCount(fixture.members[0].address)).to.equal(1n);
    expect(await fixture.committee.defaultCount(fixture.members[1].address)).to.equal(1n);
    expect(await fixture.committee.hasContributed(0, fixture.members[0].address)).to.equal(true);
    expect(await fixture.committee.hasContributed(0, fixture.members[1].address)).to.equal(true);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);
    expect(await fixture.committee.status()).to.equal(1); // ACTIVE
    expect(await fixture.committee.currentRoundIndex()).to.equal(1);
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBefore);
    await expectRoundSourcesCleared(fixture, 0);
    await expectFinancialInvariant(fixture);
  });

  it("pauses for multiple simultaneous uncovered defaults and cannot slash them twice", async function () {
    const fixture = await deployCommittee(4, CONTRIBUTION, [2, 3, 0, 1]);
    const [alice, bob] = fixture.members;

    await contribute(fixture, [2, 3]);
    await expectFinancialInvariant(fixture);
    await settleAfterDeadline(fixture);
    expect(await fixture.committee.lockedCollateral(alice.address)).to.equal(0n);
    expect(await fixture.committee.lockedCollateral(bob.address)).to.equal(0n);
    await expectFinancialInvariant(fixture);

    await contribute(fixture, [2, 3]);
    await expectFinancialInvariant(fixture);
    const roundOneDeadline = (await fixture.committee.rounds(1)).deadline;
    await time.setNextBlockTimestamp(roundOneDeadline + 1n);
    await fixture.committee.connect(fixture.outsider).settleRound();

    const round = await fixture.committee.rounds(1);
    expect(await fixture.committee.status()).to.equal(2); // PAUSED_DEFAULT
    expect(round.status).to.equal(2); // DEFAULT_RESOLUTION
    expect(round.shortfall).to.equal(2n * CONTRIBUTION);
    expect(round.pot).to.equal(2n * CONTRIBUTION);
    expect(round.paidCount).to.equal(2);
    expect(await fixture.committee.memberShortfallOwed(1, alice.address)).to.equal(CONTRIBUTION);
    expect(await fixture.committee.memberShortfallOwed(1, bob.address)).to.equal(CONTRIBUTION);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(2n);
    expect(await fixture.committee.defaultCount(alice.address)).to.equal(1n);
    expect(await fixture.committee.defaultCount(bob.address)).to.equal(1n);
    expect(await fixture.committee.isDefaulted(alice.address)).to.equal(true);
    expect(await fixture.committee.isDefaulted(bob.address)).to.equal(true);
    expect(await fixture.committee.currentRoundIndex()).to.equal(1);
    await expectFinancialInvariant(fixture);

    const potBeforeRepeat = round.pot;
    const shortfallBeforeRepeat = round.shortfall;
    await expect(
      fixture.committee.connect(fixture.outsider).settleRound(),
    ).to.be.revertedWithCustomError(fixture.committee, "InvalidState");
    expect((await fixture.committee.rounds(1)).pot).to.equal(potBeforeRepeat);
    expect((await fixture.committee.rounds(1)).shortfall).to.equal(shortfallBeforeRepeat);
    expect(await fixture.committee.unallocatedSlashedCollateral(1, alice.address)).to.equal(0n);
    expect(await fixture.committee.unallocatedSlashedCollateral(1, bob.address)).to.equal(0n);
    await expectFinancialInvariant(fixture);
  });
});
