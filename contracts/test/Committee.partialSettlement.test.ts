import { expect } from "chai";
import { ethers } from "hardhat";
import { setStorageAt, time } from "@nomicfoundation/hardhat-network-helpers";
import { Committee, MockUSDC } from "../typechain-types";

describe("Committee (Phase 1.6 Checkpoint 3B: Non-Defaulting Recipient Partial Settlement)", function () {
  const CONTRIBUTION = 100_000_000n;
  const ROUND_DURATION = 86400;
  const RESOLUTION_DURATION = 43200;

  async function deployCommittee(
    memberCount = 4,
    collateralAmount = CONTRIBUTION,
    payoutOrderIndexes?: number[],
  ) {
    const signers = await ethers.getSigners();
    const members = signers.slice(1, memberCount + 1);
    const sponsor = signers[memberCount + 1];
    const outsider = signers[memberCount + 2];
    const payoutOrder = (payoutOrderIndexes ?? members.map((_, i) => i)).map(
      (i) => members[i].address,
    );

    const MockUSDCFactory = await ethers.getContractFactory("MockUSDC");
    const mockUsdc = (await MockUSDCFactory.deploy()) as unknown as MockUSDC;
    await mockUsdc.waitForDeployment();

    for (const signer of [...members, sponsor, outsider]) {
      await mockUsdc.connect(signer).faucet();
    }

    const CommitteeFactory = await ethers.getContractFactory("Committee");
    const committee = (await CommitteeFactory.deploy(
      await mockUsdc.getAddress(),
      members[0].address,
      members.map((m) => m.address),
      payoutOrder,
      CONTRIBUTION,
      collateralAmount,
      3600,
      ROUND_DURATION,
      RESOLUTION_DURATION,
    )) as unknown as Committee;
    await committee.waitForDeployment();

    const committeeAddress = await committee.getAddress();
    for (const member of members) {
      await mockUsdc.connect(member).approve(committeeAddress, collateralAmount);
      await committee.connect(member).depositCollateral();
    }

    return { committee, mockUsdc, committeeAddress, members, sponsor, outsider, payoutOrder };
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
    return fixture.committee.connect(fixture.outsider).settleRound();
  }

  async function setupPausedWithUncoveredDefaults(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    defaultIndexes: number[],
  ) {
    const payers = fixture.members.map((_, i) => i).filter((i) => !defaultIndexes.includes(i));

    // Round 0: payers contribute, defaulters covered 1:1 -> collateral drained to 0
    await contribute(fixture, payers);
    await settleAfterDeadline(fixture);

    // Round 1: payers contribute, defaulters uncovered -> PAUSED_DEFAULT
    await contribute(fixture, payers);
    await settleAfterDeadline(fixture);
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

  async function expectFinancialInvariant(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    extraAddresses: string[] = [],
  ) {
    let ledgerTotal = 0n;
    const roundCount = Number(await fixture.committee.memberCount());
    const trackedAccounts = [...fixture.members.map((m) => m.address), ...extraAddresses];

    for (const account of trackedAccounts) {
      ledgerTotal += await fixture.committee.lockedCollateral(account);
      ledgerTotal += await fixture.committee.claimablePayout(account);
      ledgerTotal += await fixture.committee.refundableBalance(account);
    }

    for (let r = 0; r < roundCount; r++) {
      const round = await fixture.committee.rounds(r);
      ledgerTotal += round.pot;
      let subLedgerTotal = 0n;
      for (const member of fixture.members) {
        subLedgerTotal += await fixture.committee.unallocatedCash(r, member.address);
        subLedgerTotal += await fixture.committee.unallocatedMemberCure(r, member.address);
        subLedgerTotal += await fixture.committee.unallocatedSponsorCure(r, member.address);
        subLedgerTotal += await fixture.committee.unallocatedSlashedCollateral(r, member.address);
      }
      expect(round.pot).to.equal(subLedgerTotal);
    }

    const trackedLiability = await fixture.committee.totalTrackedLiability();
    const tokenBalance = await fixture.mockUsdc.balanceOf(fixture.committeeAddress);
    expect(ledgerTotal).to.equal(trackedLiability);
    expect(tokenBalance).to.be.greaterThanOrEqual(trackedLiability);
  }

  it("executes partial settlement on strict majority + recipient YES, expels defaulter, skips future expelled slot, and completes", async function () {
    const fixture = await deployCommittee(4, CONTRIBUTION);
    const [m0, m1, m2, m3] = fixture.members;
    // M2 defaults in Round 0 (covered) and Round 1 (uncovered); Round 1 recipient is M1
    await setupPausedWithUncoveredDefaults(fixture, [2]);
    const proposalId = await fixture.committee.resolutionProposalId();
    const liabilityBefore = await fixture.committee.totalTrackedLiability();
    const balanceBefore = await fixture.mockUsdc.balanceOf(fixture.committeeAddress);

    // Recipient votes YES first (1/3 -> not yet strict majority)
    await fixture.committee.connect(m1).votePartialSettlement(true);
    expect(await fixture.committee.status()).to.equal(2n); // PAUSED_DEFAULT

    // M0 votes YES (2/3 -> strict majority + recipientVotedYes -> executes immediately!)
    // M1 never missed a round so missingCollateral == 0 -> replenish == 0, netClaimable == 3 * C
    await expect(fixture.committee.connect(m0).votePartialSettlement(true))
      .to.emit(fixture.committee, "MemberExpelled")
      .withArgs(1, m2.address, proposalId)
      .and.to.emit(fixture.committee, "RoundSettled")
      .withArgs(1, m1.address, 3n * CONTRIBUTION, 0n, 3n * CONTRIBUTION)
      .and.to.emit(fixture.committee, "PartialSettlementExecuted")
      .withArgs(1, proposalId, m1.address, 1);

    // Expulsion & counters
    expect(await fixture.committee.isExpelled(m2.address)).to.equal(true);
    expect(await fixture.committee.isDefaulted(m2.address)).to.equal(false);
    expect(await fixture.committee.activeMemberCount()).to.equal(3n);
    expect(await fixture.committee.expelledMembersCount()).to.equal(1n);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);
    expect(await fixture.committee.defaultCount(m2.address)).to.equal(2n); // R0 covered + R1 expelled
    expect(await fixture.committee.memberShortfallOwed(1, m2.address)).to.equal(0n);
    expect(await fixture.committee.refundableBalance(m2.address)).to.equal(0n);

    // Round 1 settled, M1 collateral stays C, claimable = 3 * C, source ledgers cleared, no tokens transferred
    const round1 = await fixture.committee.rounds(1);
    expect(round1.status).to.equal(3n); // SETTLED
    expect(round1.payoutExecuted).to.equal(true);
    expect(round1.settledMemberCount).to.equal(3n);
    expect(round1.pot).to.equal(0n);
    expect(round1.shortfall).to.equal(0n);
    expect(await fixture.committee.lockedCollateral(m1.address)).to.equal(CONTRIBUTION);
    expect(await fixture.committee.claimablePayout(m1.address)).to.equal(3n * CONTRIBUTION);
    expect(await fixture.committee.hasReceivedPayout(m1.address)).to.equal(true);
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBefore);
    expect(await fixture.mockUsdc.balanceOf(fixture.committeeAddress)).to.equal(balanceBefore);
    await expectRoundSourcesCleared(fixture, 1);

    // Schedule skipped Round 2 (M2 expelled) and activated Round 3 (M3)
    expect((await fixture.committee.rounds(2)).status).to.equal(4n); // SKIPPED_EXPELLED
    expect((await fixture.committee.rounds(2)).payoutExecuted).to.equal(false);
    expect(await fixture.committee.currentRoundIndex()).to.equal(3n);
    expect((await fixture.committee.rounds(3)).status).to.equal(1n); // ACTIVE
    expect(await fixture.committee.status()).to.equal(1n); // ACTIVE

    // Repeated vote/execution rejected
    await expect(
      fixture.committee.connect(m3).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "InvalidState");

    // Round 3 settles with remaining 3 active members -> COMPLETED
    await contribute(fixture, [0, 1, 3]);
    await fixture.committee.connect(m3).claimPayout();
    expect(await fixture.committee.status()).to.equal(3n); // COMPLETED
    await expectFinancialInvariant(fixture);

    // Claim remaining payouts & exit balances -> totalTrackedLiability == 0
    await fixture.committee.connect(m0).claimPayout();
    await fixture.committee.connect(m1).claimPayout();
    for (const member of [m0, m1, m3]) {
      await fixture.committee.connect(member).withdrawExitBalances();
    }
    await expect(
      fixture.committee.connect(m2).withdrawExitBalances(),
    ).to.be.revertedWithCustomError(fixture.committee, "NothingToWithdraw");
    expect(await fixture.committee.totalTrackedLiability()).to.equal(0n);
  });

  it("holds PAUSED_DEFAULT until recipient votes YES, then executes immediately", async function () {
    const fixture = await deployCommittee(4, CONTRIBUTION);
    const [m0, m1, m2, m3] = fixture.members;
    await setupPausedWithUncoveredDefaults(fixture, [3]);
    const proposalId = await fixture.committee.resolutionProposalId();

    // Non-recipients reach 2/3 majority without recipient M1
    await fixture.committee.connect(m0).votePartialSettlement(true);
    await fixture.committee.connect(m2).votePartialSettlement(true);

    expect(await fixture.committee.status()).to.equal(2n); // PAUSED_DEFAULT
    expect((await fixture.committee.proposals(proposalId)).proposalExecuted).to.equal(false);
    expect(await fixture.committee.isExpelled(m3.address)).to.equal(false);

    // Non-recipient cannot trigger cured-recipient confirmation
    await expect(
      fixture.committee.connect(m0).confirmCuredRecipientPartialSettlement(),
    ).to.be.revertedWithCustomError(fixture.committee, "Unauthorized");

    // Recipient M1 votes YES -> executes immediately
    await expect(fixture.committee.connect(m1).votePartialSettlement(true))
      .to.emit(fixture.committee, "PartialSettlementExecuted")
      .withArgs(1, proposalId, m1.address, 1);

    expect(await fixture.committee.status()).to.equal(1n); // ACTIVE
    expect(await fixture.committee.isExpelled(m3.address)).to.equal(true);
    expect(await fixture.committee.currentRoundIndex()).to.equal(2n);
    await expectFinancialInvariant(fixture);
  });

  it("blocks execution on recipient NO veto while keeping cures available", async function () {
    const fixture = await deployCommittee(4, CONTRIBUTION);
    const [m0, m1, , m3] = fixture.members;
    await setupPausedWithUncoveredDefaults(fixture, [3]);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.committee.connect(m0).votePartialSettlement(true);
    await expect(fixture.committee.connect(m1).votePartialSettlement(false))
      .to.emit(fixture.committee, "PartialSettlementRejected")
      .withArgs(1, proposalId, m1.address);

    expect((await fixture.committee.proposals(proposalId)).partialSettlementBlocked).to.equal(true);
    expect((await fixture.committee.proposals(proposalId)).proposalExecuted).to.equal(false);
    expect(await fixture.committee.isExpelled(m3.address)).to.equal(false);

    // Full cure still resumes and settles normally
    await fixture.mockUsdc.connect(m3).approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee.connect(m3).cureDefault(m3.address, CONTRIBUTION);
    await fixture.committee.connect(m1).claimPayout();
    expect((await fixture.committee.rounds(1)).status).to.equal(3n); // SETTLED
    await expectFinancialInvariant(fixture);
  });

  it("expels multiple unresolved defaulters in one resolution while sparing cured members", async function () {
    const fixture = await deployCommittee(5, CONTRIBUTION);
    const [m0, m1, m2, m3, m4] = fixture.members;
    // M2, M3, M4 default in Round 0 (covered) and Round 1 (uncovered); Round 1 recipient is M1
    await setupPausedWithUncoveredDefaults(fixture, [2, 3, 4]);
    const proposalId = await fixture.committee.resolutionProposalId();

    // Sponsor cures M2 in full; M3 and M4 remain unresolved
    await fixture.mockUsdc.connect(fixture.sponsor).approve(fixture.committeeAddress, CONTRIBUTION);
    await fixture.committee.connect(fixture.sponsor).cureDefault(m2.address, CONTRIBUTION);

    // Snapshot denominator stays 2 ({M0, M1}); M0 & M1 vote YES -> expels M3 & M4 only, keeps M2!
    await fixture.committee.connect(m0).votePartialSettlement(true);
    await expect(fixture.committee.connect(m1).votePartialSettlement(true))
      .to.emit(fixture.committee, "MemberExpelled")
      .withArgs(1, m3.address, proposalId)
      .and.to.emit(fixture.committee, "MemberExpelled")
      .withArgs(1, m4.address, proposalId)
      .and.to.emit(fixture.committee, "PartialSettlementExecuted")
      .withArgs(1, proposalId, m1.address, 2);

    expect(await fixture.committee.isExpelled(m2.address)).to.equal(false);
    expect(await fixture.committee.isExpelled(m3.address)).to.equal(true);
    expect(await fixture.committee.isExpelled(m4.address)).to.equal(true);
    expect(await fixture.committee.activeMemberCount()).to.equal(3n);
    expect(await fixture.committee.expelledMembersCount()).to.equal(2n);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);
    expect(await fixture.committee.defaultCount(m2.address)).to.equal(2n);
    expect(await fixture.committee.defaultCount(m3.address)).to.equal(2n);
    expect(await fixture.committee.defaultCount(m4.address)).to.equal(2n);

    // Cure funds stayed in Round 1 pot (300 total: M0 100 + M1 100 + Sponsor cure 100) -> allocated to M1
    expect(await fixture.committee.refundableBalance(fixture.sponsor.address)).to.equal(0n);
    expect(await fixture.committee.claimablePayout(m1.address)).to.equal(3n * CONTRIBUTION);
    expect(await fixture.committee.lockedCollateral(m1.address)).to.equal(CONTRIBUTION);
    await expectRoundSourcesCleared(fixture, 1);
    await expectFinancialInvariant(fixture, [fixture.sponsor.address]);
  });

  it("allows execution at exact resolutionDeadline and reverts atomically one second after", async function () {
    const fixture = await deployCommittee(4, CONTRIBUTION);
    const [m0, m1, m2] = fixture.members;
    await setupPausedWithUncoveredDefaults(fixture, [3]);
    const round1 = await fixture.committee.rounds(1);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.committee.connect(m0).votePartialSettlement(true);

    // One second past deadline reverts and rolls back vote state
    await time.setNextBlockTimestamp(round1.resolutionDeadline + 1n);
    await expect(
      fixture.committee.connect(m1).votePartialSettlement(true),
    ).to.be.revertedWithCustomError(fixture.committee, "DeadlineExpired");
    expect((await fixture.committee.proposals(proposalId)).yesVotes).to.equal(1);
    expect((await fixture.committee.proposals(proposalId)).proposalExecuted).to.equal(false);

    // Fresh committee: vote/execute at exact resolutionDeadline succeeds
    const fixture2 = await deployCommittee(4, CONTRIBUTION);
    await setupPausedWithUncoveredDefaults(fixture2, [3]);
    const round1_2 = await fixture2.committee.rounds(1);
    await fixture2.committee.connect(fixture2.members[0]).votePartialSettlement(true);
    await time.setNextBlockTimestamp(round1_2.resolutionDeadline);
    await expect(
      fixture2.committee.connect(fixture2.members[1]).votePartialSettlement(true),
    ).to.emit(fixture2.committee, "PartialSettlementExecuted");
    expect(await fixture2.committee.status()).to.equal(1n); // ACTIVE
    expect(await fixture2.committee.isExpelled(m2.address)).to.equal(false);
  });

  it("completes immediately on the final round when a different member is expelled", async function () {
    const fixture = await deployCommittee(3, CONTRIBUTION);
    const [m0, m1, m2] = fixture.members;

    // Round 0 (M0): all pay
    await contribute(fixture, [0, 1, 2]);
    await fixture.committee.connect(m0).claimPayout();

    // Round 1 (M1): M0 misses (covered -> 0 left), M1 & M2 pay
    await contribute(fixture, [1, 2]);
    await settleAfterDeadline(fixture);
    await fixture.committee.connect(m1).claimPayout();

    // Round 2 (M2): M0 misses (uncovered -> pause), M1 & M2 pay
    await contribute(fixture, [1, 2]);
    await settleAfterDeadline(fixture);
    const proposalId = await fixture.committee.resolutionProposalId();

    await fixture.committee.connect(m1).votePartialSettlement(true);
    await expect(fixture.committee.connect(m2).votePartialSettlement(true))
      .to.emit(fixture.committee, "MemberExpelled")
      .withArgs(2, m0.address, proposalId)
      .and.to.emit(fixture.committee, "PartialSettlementExecuted")
      .withArgs(2, proposalId, m2.address, 1);

    // Current slot (R2) was settled (NOT skipped), remainingPayoutSlots == 0 -> COMPLETED
    expect(await fixture.committee.status()).to.equal(3n); // COMPLETED
    expect((await fixture.committee.rounds(2)).status).to.equal(3n); // SETTLED
    expect(await fixture.committee.activeMemberCount()).to.equal(2n);
    expect(await fixture.committee.claimablePayout(m2.address)).to.equal(2n * CONTRIBUTION);
    await expectFinancialInvariant(fixture);
  });

  it("replenishes recipient collateral on partial settlement using post-expulsion remainingContributionRounds", async function () {
    const fixture = await deployCommittee(4, CONTRIBUTION);
    const [m0, m1, m2, m3] = fixture.members;

    // Round 0 (M0): M1 and M2 miss -> covered 1:1 (collateral becomes 0 for both); M0 gets 400
    await contribute(fixture, [0, 3]);
    await settleAfterDeadline(fixture);

    // Round 1 (M1): M0, M1, M3 pay 100 cash (pot = 300); M2 misses -> uncovered (100 shortfall)
    await contribute(fixture, [0, 1, 3]);
    await settleAfterDeadline(fixture);

    await fixture.committee.connect(m0).votePartialSettlement(true);
    await fixture.committee.connect(m1).votePartialSettlement(true);

    // M2 is expelled, so only Round 3 (M3) remains -> remainingContributionRounds = 1 -> replenish = 100, claimable = 200
    expect(await fixture.committee.lockedCollateral(m1.address)).to.equal(CONTRIBUTION);
    expect(await fixture.committee.claimablePayout(m1.address)).to.equal(2n * CONTRIBUTION);
    expect(await fixture.committee.currentRoundIndex()).to.equal(3n);
    void m2;
    void m3;
    await expectFinancialInvariant(fixture);
  });

  it("triggers immediate dissolution without MemberExpelled when < 2 active members would remain", async function () {
    // 3 members, K = 150 (1.5 * C), payoutOrder [a1, a0, a2]
    const fixture2 = await deployCommittee(3, 150_000_000n, [1, 0, 2]);
    const [a0, a1, a2] = fixture2.members;

    // Round 0 (recipient a1): a0 & a1 pay 100, a2 misses (50 left). Settle -> a1 has 150.
    await contribute(fixture2, [0, 1]);
    await settleAfterDeadline(fixture2);

    // Round 1 (recipient a0): a0 & a1 pay 100, a2 misses (50 slashed, 50 shortfall -> PAUSED_DEFAULT)
    await contribute(fixture2, [0, 1]);
    await settleAfterDeadline(fixture2);

    // Simulate a second simultaneous uncovered defaulter (a1) after a prior skipped payout slot.
    const isDefaultedA1Slot = ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [a1.address, 6n]),
    );
    await setStorageAt(fixture2.committeeAddress, isDefaultedA1Slot, ethers.toBeHex(1n, 32));

    const mappingSlot = (keyType: string, key: string | bigint, slot: bigint) =>
      ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode([keyType, "uint256"], [key, slot]));
    const memberShortfallBase = mappingSlot("uint8", 1n, 15n);
    const memberShortfallSlot = ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(
        ["address", "bytes32"],
        [a1.address, memberShortfallBase],
      ),
    );
    await setStorageAt(
      fixture2.committeeAddress,
      memberShortfallSlot,
      ethers.toBeHex(50_000_000n, 32),
    );

    const roundBase = BigInt(mappingSlot("uint8", 1n, 13n));
    const roundShortfallSlot = ethers.toBeHex(roundBase + 5n, 32);
    const roundShortfall = BigInt(
      await ethers.provider.getStorage(fixture2.committeeAddress, roundShortfallSlot),
    );
    await setStorageAt(
      fixture2.committeeAddress,
      roundShortfallSlot,
      ethers.toBeHex(roundShortfall + 50_000_000n, 32),
    );

    const lifecycleSlot = BigInt(await ethers.provider.getStorage(fixture2.committeeAddress, 0n));
    // Lifecycle fields share slot 0: status, activeMemberCount, expelledMembersCount, then activeDefaultedCount.
    const updatedLifecycleSlot = (lifecycleSlot & ~(0xffn << 24n)) | (2n << 24n);
    await setStorageAt(fixture2.committeeAddress, 0n, ethers.toBeHex(updatedLifecycleSlot, 32));

    const liabilityBefore = await fixture2.committee.totalTrackedLiability();
    const proposalId = await fixture2.committee.resolutionProposalId();

    // Before resolutionDeadline, a0 (eligible recipient & voter) votes YES -> 3 - 2 = 1 < 2 -> immediate _dissolveCommittee!
    await fixture2.committee.connect(a1).votePartialSettlement(true);
    const tx = fixture2.committee.connect(a0).votePartialSettlement(true);
    await expect(tx).to.emit(fixture2.committee, "CommitteeDissolved").withArgs(1, 50_000_000n, 1);
    await expect(tx).to.not.emit(fixture2.committee, "MemberExpelled");

    expect(await fixture2.committee.status()).to.equal(4n); // DISSOLVED
    expect((await fixture2.committee.rounds(1)).status).to.equal(5n); // DISSOLVED
    expect((await fixture2.committee.proposals(proposalId)).proposalExecuted).to.equal(true);
    expect(await fixture2.committee.isExpelled(a1.address)).to.equal(false);
    expect(await fixture2.committee.isExpelled(a2.address)).to.equal(false);
    expect(await fixture2.committee.activeMemberCount()).to.equal(3n);
    expect(await fixture2.committee.expelledMembersCount()).to.equal(0n);
    expect(await fixture2.committee.activeDefaultedCount()).to.equal(0n);
    expect(await fixture2.committee.defaultCount(a2.address)).to.equal(2n);
    expect(await fixture2.committee.refundableBalance(a0.address)).to.equal(150_000_000n); // 100 cash + 50 forfeitedPool
    expect(await fixture2.committee.refundableBalance(a1.address)).to.equal(100_000_000n); // 100 cash
    expect(await fixture2.committee.totalTrackedLiability()).to.equal(liabilityBefore);

    await fixture2.committee.connect(a0).withdrawExitBalances();
    await fixture2.committee.connect(a1).withdrawExitBalances();
    expect(await fixture2.committee.totalTrackedLiability()).to.equal(0n);
  });
});
