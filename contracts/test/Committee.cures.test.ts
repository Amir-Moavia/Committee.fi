import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { Committee, MockUSDC } from "../typechain-types";

describe("Committee (Phase 1.5 Default Cure & Sponsor Cure)", function () {
  const CONTRIBUTION = 100_000_000n;
  const ROUND_DURATION = 86400;
  const RESOLUTION_DURATION = 43200;

  async function deployCommittee(memberCount = 3, collateralAmount = CONTRIBUTION) {
    const signers = await ethers.getSigners();
    const members = signers.slice(1, memberCount + 1);
    const sponsorOne = signers[memberCount + 1];
    const sponsorTwo = signers[memberCount + 2];
    const payoutOrder = members.map((member) => member.address);

    const MockUSDCFactory = await ethers.getContractFactory("MockUSDC");
    const mockUsdc = (await MockUSDCFactory.deploy()) as unknown as MockUSDC;
    await mockUsdc.waitForDeployment();

    for (const signer of [...members, sponsorOne, sponsorTwo]) {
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

    return { mockUsdc, committee, committeeAddress, members, sponsorOne, sponsorTwo };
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
    return fixture.committee.connect(fixture.sponsorOne).settleRound();
  }

  async function setupPausedSingleDefaulter(
    collateralAmount = 150_000_000n,
  ): Promise<Awaited<ReturnType<typeof deployCommittee>>> {
    const fixture = await deployCommittee(3, collateralAmount);

    // Round 0: member 2 misses -> covered by 100 collateral, leaving 50 locked
    await contribute(fixture, [0, 1]);
    await settleAfterDeadline(fixture);

    // Round 1: member 2 misses again -> 50 slashed, 50 uncovered shortfall
    await contribute(fixture, [0, 1]);
    await settleAfterDeadline(fixture);

    return fixture;
  }

  async function setupPausedTwoDefaulters() {
    const fixture = await deployCommittee(4, CONTRIBUTION);

    // Round 0: members 2 and 3 miss -> covered 1:1, leaving 0 collateral each
    await contribute(fixture, [0, 1]);
    await settleAfterDeadline(fixture);

    // Round 1: members 2 and 3 miss again -> 100 shortfall each (200 total)
    await contribute(fixture, [0, 1]);
    await settleAfterDeadline(fixture);

    return fixture;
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

  it("handles self-funded partial cure without resuming or clearing default", async function () {
    const fixture = await setupPausedSingleDefaulter();
    const defaulter = fixture.members[2];
    const partialAmount = 20_000_000n;

    await fixture.mockUsdc.connect(defaulter).approve(fixture.committeeAddress, partialAmount);
    await expect(fixture.committee.connect(defaulter).cureDefault(defaulter.address, partialAmount))
      .to.emit(fixture.committee, "DefaultCured")
      .withArgs(1, defaulter.address, defaulter.address, partialAmount, 30_000_000n, 30_000_000n);

    expect(await fixture.committee.status()).to.equal(2n); // PAUSED_DEFAULT
    expect(await fixture.committee.isDefaulted(defaulter.address)).to.equal(true);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(1n);
    expect(await fixture.committee.defaultCount(defaulter.address)).to.equal(1n);
    expect(await fixture.committee.hasContributed(1, defaulter.address)).to.equal(false);
    expect(await fixture.committee.memberShortfallOwed(1, defaulter.address)).to.equal(30_000_000n);
    expect(await fixture.committee.unallocatedMemberCure(1, defaulter.address)).to.equal(
      partialAmount,
    );
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulter.address)).to.equal(0n);
    expect(await fixture.committee.sponsorAddress(1, defaulter.address)).to.equal(
      ethers.ZeroAddress,
    );

    const round = await fixture.committee.rounds(1);
    expect(round.status).to.equal(2n); // DEFAULT_RESOLUTION
    expect(round.shortfall).to.equal(30_000_000n);
    expect(round.pot).to.equal(270_000_000n);
    expect(round.paidCount).to.equal(2n);

    await expectFinancialInvariant(fixture);
  });

  it("handles self-funded full cure, resumes ACTIVE without auto-settling, and settles on claimPayout", async function () {
    const fixture = await setupPausedSingleDefaulter();
    const recipient = fixture.members[1];
    const defaulter = fixture.members[2];
    const fullShortfall = 50_000_000n;

    await fixture.mockUsdc.connect(defaulter).approve(fixture.committeeAddress, fullShortfall);
    await expect(fixture.committee.connect(defaulter).cureDefault(defaulter.address, fullShortfall))
      .to.emit(fixture.committee, "DefaultCured")
      .withArgs(1, defaulter.address, defaulter.address, fullShortfall, 0n, 0n)
      .and.to.emit(fixture.committee, "CommitteeResumed")
      .withArgs(1, 1n);

    expect(await fixture.committee.status()).to.equal(1n); // ACTIVE
    expect(await fixture.committee.isDefaulted(defaulter.address)).to.equal(false);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);
    expect(await fixture.committee.defaultCount(defaulter.address)).to.equal(2n);
    expect(await fixture.committee.hasContributed(1, defaulter.address)).to.equal(true);
    expect(await fixture.committee.memberShortfallOwed(1, defaulter.address)).to.equal(0n);
    expect(await fixture.committee.unallocatedMemberCure(1, defaulter.address)).to.equal(
      fullShortfall,
    );

    const roundBeforeSettle = await fixture.committee.rounds(1);
    expect(roundBeforeSettle.status).to.equal(1n); // ACTIVE
    expect(roundBeforeSettle.payoutExecuted).to.equal(false);
    expect(roundBeforeSettle.pot).to.equal(300_000_000n);
    expect(roundBeforeSettle.paidCount).to.equal(3n);

    await expectFinancialInvariant(fixture);

    // Must not allow duplicate cure once resumed
    await expect(
      fixture.committee.connect(defaulter).cureDefault(defaulter.address, 1n),
    ).to.be.revertedWithCustomError(fixture.committee, "InvalidState");

    // Recipient settles and claims via claimPayout(), zeroing all sub-ledgers
    await expect(fixture.committee.connect(recipient).claimPayout())
      .to.emit(fixture.committee, "RoundSettled")
      .withArgs(1, recipient.address, 300_000_000n, 0n, 300_000_000n)
      .and.to.emit(fixture.committee, "PayoutClaimed")
      .withArgs(recipient.address, 300_000_000n);

    expect(await fixture.committee.unallocatedMemberCure(1, defaulter.address)).to.equal(0n);
    expect(await fixture.committee.unallocatedSlashedCollateral(1, defaulter.address)).to.equal(0n);
    expect(await fixture.committee.currentRoundIndex()).to.equal(2n);
    await expectFinancialInvariant(fixture);
  });

  it("handles sponsor partial and full cures with separate sponsor provenance", async function () {
    const fixture = await setupPausedSingleDefaulter();
    const defaulter = fixture.members[2];
    const sponsor = fixture.sponsorOne;

    // First partial cure by sponsor
    await fixture.mockUsdc.connect(sponsor).approve(fixture.committeeAddress, 20_000_000n);
    await expect(fixture.committee.connect(sponsor).cureDefault(defaulter.address, 20_000_000n))
      .to.emit(fixture.committee, "DefaultCured")
      .withArgs(1, defaulter.address, sponsor.address, 20_000_000n, 30_000_000n, 30_000_000n);

    expect(await fixture.committee.sponsorAddress(1, defaulter.address)).to.equal(sponsor.address);
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulter.address)).to.equal(
      20_000_000n,
    );
    expect(await fixture.committee.unallocatedMemberCure(1, defaulter.address)).to.equal(0n);
    expect(await fixture.committee.status()).to.equal(2n); // PAUSED_DEFAULT

    // Second partial cure by the same sponsor completes the cure
    await fixture.mockUsdc.connect(sponsor).approve(fixture.committeeAddress, 30_000_000n);
    await expect(fixture.committee.connect(sponsor).cureDefault(defaulter.address, 30_000_000n))
      .to.emit(fixture.committee, "DefaultCured")
      .withArgs(1, defaulter.address, sponsor.address, 30_000_000n, 0n, 0n)
      .and.to.emit(fixture.committee, "CommitteeResumed")
      .withArgs(1, 1n);

    expect(await fixture.committee.status()).to.equal(1n); // ACTIVE
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulter.address)).to.equal(
      50_000_000n,
    );
    expect(await fixture.committee.unallocatedMemberCure(1, defaulter.address)).to.equal(0n);

    await expectFinancialInvariant(fixture);

    // Explicit settleRound() finalizes and zeroes sponsor cure sub-ledger
    await fixture.committee.connect(fixture.sponsorOne).settleRound();
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulter.address)).to.equal(0n);
    expect(await fixture.committee.claimablePayout(fixture.members[1].address)).to.equal(
      300_000_000n,
    );
    await expectFinancialInvariant(fixture);
  });

  it("tracks mixed self and sponsor partial cures separately in the same round", async function () {
    const fixture = await setupPausedSingleDefaulter();
    const defaulter = fixture.members[2];
    const sponsor = fixture.sponsorOne;

    await fixture.mockUsdc.connect(defaulter).approve(fixture.committeeAddress, 15_000_000n);
    await fixture.committee.connect(defaulter).cureDefault(defaulter.address, 15_000_000n);

    await fixture.mockUsdc.connect(sponsor).approve(fixture.committeeAddress, 35_000_000n);
    await fixture.committee.connect(sponsor).cureDefault(defaulter.address, 35_000_000n);

    expect(await fixture.committee.unallocatedMemberCure(1, defaulter.address)).to.equal(
      15_000_000n,
    );
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulter.address)).to.equal(
      35_000_000n,
    );
    expect(await fixture.committee.sponsorAddress(1, defaulter.address)).to.equal(sponsor.address);
    expect(await fixture.committee.status()).to.equal(1n); // ACTIVE
    await expectFinancialInvariant(fixture);
  });

  it("keeps PAUSED_DEFAULT and immutable proposal snapshot when one of two defaulters cures", async function () {
    const fixture = await setupPausedTwoDefaulters();
    const defaulterA = fixture.members[2];
    const defaulterB = fixture.members[3];
    const proposalId = await fixture.committee.resolutionProposalId();

    const proposalBefore = await fixture.committee.getResolutionProposalState(proposalId);
    expect(proposalBefore.eligibleVoterCount).to.equal(2n);

    // Defaulter A fully cures; Defaulter B remains defaulted
    await fixture.mockUsdc.connect(defaulterA).approve(fixture.committeeAddress, CONTRIBUTION);
    await expect(
      fixture.committee.connect(defaulterA).cureDefault(defaulterA.address, CONTRIBUTION),
    )
      .to.emit(fixture.committee, "DefaultCured")
      .withArgs(1, defaulterA.address, defaulterA.address, CONTRIBUTION, 0n, CONTRIBUTION);

    expect(await fixture.committee.status()).to.equal(2n); // PAUSED_DEFAULT
    expect(await fixture.committee.isDefaulted(defaulterA.address)).to.equal(false);
    expect(await fixture.committee.isDefaulted(defaulterB.address)).to.equal(true);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(1n);
    expect(await fixture.committee.defaultCount(defaulterA.address)).to.equal(2n);
    expect(await fixture.committee.defaultCount(defaulterB.address)).to.equal(1n);

    // Snapshot remains immutable
    const proposalAfter = await fixture.committee.getResolutionProposalState(proposalId);
    expect(proposalAfter.eligibleVoterCount).to.equal(2n);
    const defaulterAVoterState = await fixture.committee.getResolutionMemberState(
      proposalId,
      defaulterA.address,
    );
    expect(defaulterAVoterState.isEligibleVoter).to.equal(false);

    // Now Defaulter B is fully cured by sponsorOne -> resumes ACTIVE
    await fixture.mockUsdc
      .connect(fixture.sponsorOne)
      .approve(fixture.committeeAddress, CONTRIBUTION);
    await expect(
      fixture.committee.connect(fixture.sponsorOne).cureDefault(defaulterB.address, CONTRIBUTION),
    )
      .to.emit(fixture.committee, "DefaultCured")
      .withArgs(1, defaulterB.address, fixture.sponsorOne.address, CONTRIBUTION, 0n, 0n)
      .and.to.emit(fixture.committee, "CommitteeResumed")
      .withArgs(1, proposalId);

    expect(await fixture.committee.status()).to.equal(1n); // ACTIVE
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);
    expect(await fixture.committee.defaultCount(defaulterB.address)).to.equal(2n);
    await expectFinancialInvariant(fixture);
  });

  it("rejects invalid defaulters, zero amount, and excessive cure amounts", async function () {
    const fixture = await setupPausedSingleDefaulter();
    const healthyMember = fixture.members[0];
    const defaulter = fixture.members[2];

    await expect(
      fixture.committee.connect(fixture.sponsorOne).cureDefault(ethers.ZeroAddress, 1n),
    ).to.be.revertedWithCustomError(fixture.committee, "ZeroAddress");

    await expect(
      fixture.committee.connect(fixture.sponsorOne).cureDefault(fixture.sponsorTwo.address, 1n),
    ).to.be.revertedWithCustomError(fixture.committee, "NotDefaulted");

    await expect(
      fixture.committee.connect(fixture.sponsorOne).cureDefault(healthyMember.address, 1n),
    ).to.be.revertedWithCustomError(fixture.committee, "NotDefaulted");

    await expect(
      fixture.committee.connect(defaulter).cureDefault(defaulter.address, 0n),
    ).to.be.revertedWithCustomError(fixture.committee, "InvalidCureAmount");

    await expect(
      fixture.committee.connect(defaulter).cureDefault(defaulter.address, 50_000_001n),
    ).to.be.revertedWithCustomError(fixture.committee, "ExceedsShortfall");
  });

  it("rejects defaulted sponsors and second distinct external sponsors", async function () {
    const fixture = await setupPausedTwoDefaulters();
    const defaulterA = fixture.members[2];
    const defaulterB = fixture.members[3];

    // Defaulter B cannot sponsor Defaulter A while B is in unresolved default
    await fixture.mockUsdc.connect(defaulterB).approve(fixture.committeeAddress, 10_000_000n);
    await expect(
      fixture.committee.connect(defaulterB).cureDefault(defaulterA.address, 10_000_000n),
    ).to.be.revertedWithCustomError(fixture.committee, "SponsorInDefault");

    // sponsorOne partially cures Defaulter A
    await fixture.mockUsdc
      .connect(fixture.sponsorOne)
      .approve(fixture.committeeAddress, 25_000_000n);
    await fixture.committee
      .connect(fixture.sponsorOne)
      .cureDefault(defaulterA.address, 25_000_000n);

    // sponsorTwo cannot also sponsor Defaulter A in the same round
    await fixture.mockUsdc
      .connect(fixture.sponsorTwo)
      .approve(fixture.committeeAddress, 25_000_000n);
    await expect(
      fixture.committee.connect(fixture.sponsorTwo).cureDefault(defaulterA.address, 25_000_000n),
    ).to.be.revertedWithCustomError(fixture.committee, "DuplicateSponsor");
  });

  it("enforces resolutionDeadline boundary and active-state guard", async function () {
    const fixture = await setupPausedSingleDefaulter();
    const defaulter = fixture.members[2];
    const round = await fixture.committee.rounds(1);

    // Exact deadline is accepted
    await fixture.mockUsdc.connect(defaulter).approve(fixture.committeeAddress, 20_000_000n);
    await time.setNextBlockTimestamp(round.resolutionDeadline);
    await fixture.committee.connect(defaulter).cureDefault(defaulter.address, 10_000_000n);

    // Past deadline is rejected
    await time.setNextBlockTimestamp(round.resolutionDeadline + 1n);
    await expect(
      fixture.committee.connect(defaulter).cureDefault(defaulter.address, 10_000_000n),
    ).to.be.revertedWithCustomError(fixture.committee, "DeadlineExpired");

    // Active committee cannot be cured
    const freshFixture = await deployCommittee(3, CONTRIBUTION);
    await expect(
      freshFixture.committee
        .connect(freshFixture.members[0])
        .cureDefault(freshFixture.members[0].address, 1n),
    ).to.be.revertedWithCustomError(freshFixture.committee, "InvalidState");
  });

  it("allows one sponsor to cure multiple different defaulted members in the same round", async function () {
    const fixture = await setupPausedTwoDefaulters();
    const defaulterA = fixture.members[2];
    const defaulterB = fixture.members[3];
    const sponsor = fixture.sponsorOne;

    await fixture.mockUsdc.connect(sponsor).approve(fixture.committeeAddress, 2n * CONTRIBUTION);

    await fixture.committee.connect(sponsor).cureDefault(defaulterA.address, CONTRIBUTION);
    expect(await fixture.committee.sponsorAddress(1, defaulterA.address)).to.equal(sponsor.address);
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulterA.address)).to.equal(
      CONTRIBUTION,
    );
    expect(await fixture.committee.status()).to.equal(2n); // PAUSED_DEFAULT

    await fixture.committee.connect(sponsor).cureDefault(defaulterB.address, CONTRIBUTION);
    expect(await fixture.committee.sponsorAddress(1, defaulterB.address)).to.equal(sponsor.address);
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulterB.address)).to.equal(
      CONTRIBUTION,
    );
    expect(await fixture.committee.status()).to.equal(1n); // ACTIVE
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);

    await expectFinancialInvariant(fixture);
  });

  it("allows a fully cured member to subsequently sponsor another defaulted member", async function () {
    const fixture = await setupPausedTwoDefaulters();
    const defaulterA = fixture.members[2];
    const defaulterB = fixture.members[3];

    // Defaulter A self-cures in full
    await fixture.mockUsdc.connect(defaulterA).approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee.connect(defaulterA).cureDefault(defaulterA.address, CONTRIBUTION);
    expect(await fixture.committee.isDefaulted(defaulterA.address)).to.equal(false);

    // Now cured Defaulter A sponsors Defaulter B
    await fixture.mockUsdc.connect(defaulterA).approve(fixture.committeeAddress, CONTRIBUTION);
    await expect(
      fixture.committee.connect(defaulterA).cureDefault(defaulterB.address, CONTRIBUTION),
    )
      .to.emit(fixture.committee, "DefaultCured")
      .withArgs(1, defaulterB.address, defaulterA.address, CONTRIBUTION, 0n, 0n)
      .and.to.emit(fixture.committee, "CommitteeResumed")
      .withArgs(1, 1n);

    expect(await fixture.committee.sponsorAddress(1, defaulterB.address)).to.equal(
      defaulterA.address,
    );
    expect(await fixture.committee.unallocatedMemberCure(1, defaulterA.address)).to.equal(
      CONTRIBUTION,
    );
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulterB.address)).to.equal(
      CONTRIBUTION,
    );
    expect(await fixture.committee.status()).to.equal(1n); // ACTIVE
    await expectFinancialInvariant(fixture);
  });

  it("handles multiple defaulted members with asymmetric shortfalls and different partial cures", async function () {
    // 4 members, collateral = 150 mUSDC (1.5 * C)
    const fixture = await deployCommittee(4, (3n * CONTRIBUTION) / 2n);
    const [, partialCollateralDefaulter, m2, zeroCollateralDefaulter] = fixture.members;

    // Round 0 (recipient m0): zeroCollateralDefaulter (m3) misses -> 100 slashed (50 left)
    await contribute(fixture, [0, 1, 2]);
    await settleAfterDeadline(fixture);

    // Round 1 (recipient m1): m3 misses again -> 50 slashed, 50 shortfall -> PAUSED_DEFAULT
    // m3 self-cures 50 -> Round 1 resumes ACTIVE and settles (m1 receives 400, still 150 collateral)
    await contribute(fixture, [0, 1, 2]);
    await settleAfterDeadline(fixture);
    await fixture.mockUsdc
      .connect(zeroCollateralDefaulter)
      .approve(fixture.committeeAddress, 50_000_000n);
    await fixture.committee
      .connect(zeroCollateralDefaulter)
      .cureDefault(zeroCollateralDefaulter.address, 50_000_000n);
    await fixture.committee.connect(partialCollateralDefaulter).settleRound();

    // Round 2 (recipient m2): partialCollateralDefaulter (m1) has 150 collateral, m3 has 0 collateral.
    // Both miss Round 2 -> m1 covered (50 collateral left), m3 has 100 shortfall -> pause, m3 cures 100, m2 settles
    await contribute(fixture, [0, 2]);
    await settleAfterDeadline(fixture);
    expect(await fixture.committee.lockedCollateral(partialCollateralDefaulter.address)).to.equal(
      50_000_000n,
    );
    await fixture.mockUsdc
      .connect(zeroCollateralDefaulter)
      .approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee
      .connect(zeroCollateralDefaulter)
      .cureDefault(zeroCollateralDefaulter.address, CONTRIBUTION);
    await fixture.committee.connect(m2).settleRound();

    // Round 3: m1 has 50 collateral (partial), m3 has 0 collateral (zero).
    // Both miss Round 3 -> m1 owes 50, m3 owes 100 -> aggregate shortfall = 150.
    await contribute(fixture, [0, 2]);
    await settleAfterDeadline(fixture);

    expect(
      await fixture.committee.memberShortfallOwed(3, partialCollateralDefaulter.address),
    ).to.equal(50_000_000n);
    expect(
      await fixture.committee.memberShortfallOwed(3, zeroCollateralDefaulter.address),
    ).to.equal(100_000_000n);
    expect((await fixture.committee.rounds(3)).shortfall).to.equal(150_000_000n);

    // Apply different partial cure amounts: 15 mUSDC for m1, 40 mUSDC for m3
    await fixture.mockUsdc
      .connect(partialCollateralDefaulter)
      .approve(fixture.committeeAddress, 15_000_000n);
    await fixture.committee
      .connect(partialCollateralDefaulter)
      .cureDefault(partialCollateralDefaulter.address, 15_000_000n);

    await fixture.mockUsdc
      .connect(fixture.sponsorOne)
      .approve(fixture.committeeAddress, 40_000_000n);
    await fixture.committee
      .connect(fixture.sponsorOne)
      .cureDefault(zeroCollateralDefaulter.address, 40_000_000n);

    expect(
      await fixture.committee.memberShortfallOwed(3, partialCollateralDefaulter.address),
    ).to.equal(35_000_000n);
    expect(
      await fixture.committee.memberShortfallOwed(3, zeroCollateralDefaulter.address),
    ).to.equal(60_000_000n);
    expect((await fixture.committee.rounds(3)).shortfall).to.equal(95_000_000n);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(2n);
    await expectFinancialInvariant(fixture);
  });

  it("rejects re-curing a fully cured member while another member remains defaulted", async function () {
    const fixture = await setupPausedTwoDefaulters();
    const defaulterA = fixture.members[2];

    await fixture.mockUsdc.connect(defaulterA).approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee.connect(defaulterA).cureDefault(defaulterA.address, CONTRIBUTION);

    expect(await fixture.committee.status()).to.equal(2n); // still PAUSED_DEFAULT
    expect(await fixture.committee.isDefaulted(defaulterA.address)).to.equal(false);

    await fixture.mockUsdc.connect(fixture.sponsorOne).approve(fixture.committeeAddress, 1n);
    await expect(
      fixture.committee.connect(fixture.sponsorOne).cureDefault(defaulterA.address, 1n),
    ).to.be.revertedWithCustomError(fixture.committee, "NotDefaulted");
  });

  it("rolls back all cure state when ERC-20 safeTransferFrom fails", async function () {
    const fixture = await setupPausedSingleDefaulter();
    const defaulter = fixture.members[2];
    const sponsor = fixture.sponsorOne;

    // Drain sponsor balance so safeTransferFrom reverts with ERC20InsufficientBalance
    const sponsorBalance = await fixture.mockUsdc.balanceOf(sponsor.address);
    await fixture.mockUsdc.connect(sponsor).transfer(fixture.sponsorTwo.address, sponsorBalance);
    await fixture.mockUsdc.connect(sponsor).approve(fixture.committeeAddress, 25_000_000n);

    const owedBefore = await fixture.committee.memberShortfallOwed(1, defaulter.address);
    const roundBefore = await fixture.committee.rounds(1);
    const liabilityBefore = await fixture.committee.totalTrackedLiability();

    await expect(
      fixture.committee.connect(sponsor).cureDefault(defaulter.address, 25_000_000n),
    ).to.be.revertedWithCustomError(fixture.mockUsdc, "ERC20InsufficientBalance");

    const roundAfter = await fixture.committee.rounds(1);
    expect(await fixture.committee.memberShortfallOwed(1, defaulter.address)).to.equal(owedBefore);
    expect(roundAfter.shortfall).to.equal(roundBefore.shortfall);
    expect(roundAfter.pot).to.equal(roundBefore.pot);
    expect(await fixture.committee.sponsorAddress(1, defaulter.address)).to.equal(
      ethers.ZeroAddress,
    );
    expect(await fixture.committee.unallocatedMemberCure(1, defaulter.address)).to.equal(0n);
    expect(await fixture.committee.unallocatedSponsorCure(1, defaulter.address)).to.equal(0n);
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBefore);
    await expectFinancialInvariant(fixture);
  });
});
