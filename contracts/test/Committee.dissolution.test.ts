import { expect } from "chai";
import { ethers } from "hardhat";
import { setStorageAt, time } from "@nomicfoundation/hardhat-network-helpers";
import { Committee, MockUSDC } from "../typechain-types";

describe("Committee (Phase 1.6 Checkpoint 1: Refund Accounting, Forfeiture & Dissolution)", function () {
  const CONTRIBUTION = 100_000_000n;
  const ROUND_DURATION = 86400;
  const RESOLUTION_DURATION = 43200;

  async function deployCommittee(memberCount = 5, collateralAmount = 150_000_000n) {
    const signers = await ethers.getSigners();
    const members = signers.slice(1, memberCount + 1);
    const sponsor = signers[memberCount + 1];
    const outsider = signers[memberCount + 2];
    const payoutOrder = members.map((member) => member.address);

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

    return { mockUsdc, committee, committeeAddress, members, sponsor, outsider };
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

  async function expectFinancialInvariant(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    extraAddresses: string[] = [],
  ) {
    let ledgerTotal = 0n;
    const roundCount = Number(await fixture.committee.memberCount());
    const trackedAccounts = [...fixture.members.map((member) => member.address), ...extraAddresses];

    for (const account of trackedAccounts) {
      ledgerTotal += await fixture.committee.lockedCollateral(account);
      ledgerTotal += await fixture.committee.claimablePayout(account);
      ledgerTotal += await fixture.committee.refundableBalance(account);
    }

    for (let roundIndex = 0; roundIndex < roundCount; roundIndex++) {
      const round = await fixture.committee.rounds(roundIndex);
      ledgerTotal += round.pot;

      let subLedgerTotal = 0n;
      for (const member of fixture.members) {
        subLedgerTotal += await fixture.committee.unallocatedCash(roundIndex, member.address);
        subLedgerTotal += await fixture.committee.unallocatedMemberCure(roundIndex, member.address);
        subLedgerTotal += await fixture.committee.unallocatedSponsorCure(
          roundIndex,
          member.address,
        );
        subLedgerTotal += await fixture.committee.unallocatedSlashedCollateral(
          roundIndex,
          member.address,
        );
      }
      expect(round.pot).to.equal(subLedgerTotal);
    }

    const trackedLiability = await fixture.committee.totalTrackedLiability();
    const tokenBalance = await fixture.mockUsdc.balanceOf(fixture.committeeAddress);
    expect(ledgerTotal).to.equal(trackedLiability);
    expect(tokenBalance).to.be.greaterThanOrEqual(trackedLiability);
  }

  /**
   * Mirrors SMART_CONTRACT_DESIGN.md §3.5 Example A (5 members, C = 100, K = 150) up to Round 2 pause.
   */
  async function setupFiveMemberExampleAPaused() {
    const fixture = await deployCommittee(5, 150_000_000n);
    const [m1, m2, , m4, m5] = fixture.members;

    // Round 0 (M1 payout): M1..M4 pay 100 cash, M5 misses (covered -> 50 collateral left).
    await contribute(fixture, [0, 1, 2, 3]);
    await settleAfterDeadline(fixture);
    await fixture.committee.connect(m1).claimPayout();

    // Round 1 (M2 payout): M2..M4 pay 100 cash, M1 misses (50 left), M5 misses (50 left -> 50 shortfall).
    await contribute(fixture, [1, 2, 3]);
    await settleAfterDeadline(fixture);
    await fixture.mockUsdc.connect(fixture.sponsor).approve(fixture.committeeAddress, 50_000_000n);
    await fixture.committee.connect(fixture.sponsor).cureDefault(m5.address, 50_000_000n);
    await fixture.committee.connect(m2).claimPayout();

    // Round 2 (M3 payout): M2, M3 pay 100 cash; M4 covered (50 left); M1 (50 slashed, 50 shortfall); M5 (0 slashed, 100 shortfall).
    await contribute(fixture, [1, 2]);
    await settleAfterDeadline(fixture);

    // M1 partial self-cure (20); Sponsor full cure for M5 (100) -> 30 shortfall remains on M1.
    await fixture.mockUsdc.connect(m1).approve(fixture.committeeAddress, 20_000_000n);
    await fixture.committee.connect(m1).cureDefault(m1.address, 20_000_000n);

    await fixture.mockUsdc.connect(fixture.sponsor).approve(fixture.committeeAddress, 100_000_000n);
    await fixture.committee.connect(fixture.sponsor).cureDefault(m5.address, 100_000_000n);

    expect(await fixture.committee.status()).to.equal(2n); // PAUSED_DEFAULT
    expect(await fixture.committee.lockedCollateral(m4.address)).to.equal(50_000_000n);
    await expectFinancialInvariant(fixture, [fixture.sponsor.address]);
    return fixture;
  }

  it("reverts external dissolution before and exactly at resolutionDeadline", async function () {
    const fixture = await setupFiveMemberExampleAPaused();
    const round = await fixture.committee.rounds(2);

    await expect(
      fixture.committee.connect(fixture.outsider).dissolveCommittee(),
    ).to.be.revertedWithCustomError(fixture.committee, "ResolutionDeadlineNotExpired");

    await time.setNextBlockTimestamp(round.resolutionDeadline);
    await expect(
      fixture.committee.connect(fixture.outsider).dissolveCommittee(),
    ).to.be.revertedWithCustomError(fixture.committee, "ResolutionDeadlineNotExpired");

    expect(await fixture.committee.status()).to.equal(2n); // PAUSED_DEFAULT
    await expectFinancialInvariant(fixture, [fixture.sponsor.address]);
  });

  it("executes permissionless dissolution after deadline with exact refunds, forfeiture, dust, and exit withdrawals", async function () {
    const fixture = await setupFiveMemberExampleAPaused();
    const [m1, m2, m3, m4, m5] = fixture.members;
    const round = await fixture.committee.rounds(2);

    const liabilityBefore = await fixture.committee.totalTrackedLiability();
    await time.setNextBlockTimestamp(round.resolutionDeadline + 1n);

    // Forfeited pool = 50_000_000 (M1's partial slash); E = 3 ({M3, M4, M5})
    await expect(fixture.committee.connect(fixture.outsider).dissolveCommittee())
      .to.emit(fixture.committee, "CommitteeDissolved")
      .withArgs(2, 50_000_000n, 3);

    expect(await fixture.committee.status()).to.equal(4n); // DISSOLVED
    const dissolvedRound = await fixture.committee.rounds(2);
    expect(dissolvedRound.status).to.equal(5n); // DISSOLVED
    expect(dissolvedRound.pot).to.equal(0n);
    expect(dissolvedRound.shortfall).to.equal(0n);
    expect(await fixture.committee.activeDefaultedCount()).to.equal(0n);
    expect(await fixture.committee.isDefaulted(m1.address)).to.equal(false);
    expect(await fixture.committee.defaultCount(m1.address)).to.equal(2n); // R1 covered + R2 unresolved
    expect(await fixture.committee.memberShortfallOwed(2, m1.address)).to.equal(0n);

    // Exact refundableBalance checks:
    // M1: 20 (partial self-cure)
    // M2: 100 (cash)
    // M3: 100 (cash) + 16_666_666 + 2 dust = 116_666_668
    // M4: 100 (resolved covered collateral) + 16_666_666 = 116_666_666
    // M5: 0 (sponsor gets 100 cure) + 16_666_666 = 16_666_666
    // Sponsor: 100 (sponsor cure for M5)
    expect(await fixture.committee.refundableBalance(m1.address)).to.equal(20_000_000n);
    expect(await fixture.committee.refundableBalance(m2.address)).to.equal(100_000_000n);
    expect(await fixture.committee.refundableBalance(m3.address)).to.equal(116_666_668n);
    expect(await fixture.committee.refundableBalance(m4.address)).to.equal(116_666_666n);
    expect(await fixture.committee.refundableBalance(m5.address)).to.equal(16_666_666n);
    expect(await fixture.committee.refundableBalance(fixture.sponsor.address)).to.equal(
      100_000_000n,
    );

    // Conservation preserved across internal reallocation
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBefore);
    await expectFinancialInvariant(fixture, [fixture.sponsor.address]);

    // Every member + sponsor withdraws exit balances cleanly
    await expect(fixture.committee.connect(m1).withdrawExitBalances())
      .to.emit(fixture.committee, "ExitBalanceWithdrawn")
      .withArgs(m1.address, 20_000_000n);
    await expect(fixture.committee.connect(m2).withdrawExitBalances())
      .to.emit(fixture.committee, "ExitBalanceWithdrawn")
      .withArgs(m2.address, 250_000_000n); // 150 locked + 100 refund
    await expect(fixture.committee.connect(m3).withdrawExitBalances())
      .to.emit(fixture.committee, "ExitBalanceWithdrawn")
      .withArgs(m3.address, 266_666_668n); // 150 locked + 116_666_668 refund
    await expect(fixture.committee.connect(m4).withdrawExitBalances())
      .to.emit(fixture.committee, "ExitBalanceWithdrawn")
      .withArgs(m4.address, 166_666_666n); // 50 locked + 116_666_666 refund
    await expect(fixture.committee.connect(m5).withdrawExitBalances())
      .to.emit(fixture.committee, "ExitBalanceWithdrawn")
      .withArgs(m5.address, 16_666_666n); // 0 locked + 16_666_666 refund
    await expect(fixture.committee.connect(fixture.sponsor).withdrawExitBalances())
      .to.emit(fixture.committee, "ExitBalanceWithdrawn")
      .withArgs(fixture.sponsor.address, 100_000_000n);

    expect(await fixture.committee.totalTrackedLiability()).to.equal(0n);
    expect(await fixture.mockUsdc.balanceOf(fixture.committeeAddress)).to.equal(0n);

    // Repeat withdrawals revert with NothingToWithdraw
    await expect(
      fixture.committee.connect(m3).withdrawExitBalances(),
    ).to.be.revertedWithCustomError(fixture.committee, "NothingToWithdraw");
    await expect(
      fixture.committee.connect(fixture.sponsor).withdrawExitBalances(),
    ).to.be.revertedWithCustomError(fixture.committee, "NothingToWithdraw");
  });

  it("uses Tier 2 single-recipient fallback when only a covered prior recipient is non-defaulted", async function () {
    // 3 members, K = 150 (1.5 * C)
    const fixture = await deployCommittee(3, 150_000_000n);
    const [m1, m2, m3] = fixture.members;

    // Round 0: all miss -> all covered (50 collateral left for m2, m3; m1 replenished to 150); M1 gets 300
    await settleAfterDeadline(fixture);
    await fixture.committee.connect(m1).claimPayout();

    // Round 1: all miss -> m1 covered (100 slashed, 50 left); m2 & m3 have 50 slashed, 50 shortfall each -> PAUSED_DEFAULT
    // Tier 1 is empty because m1 already received R0 payout; Tier 2 selects {m1} (E = 1)
    await settleAfterDeadline(fixture);
    const round1 = await fixture.committee.rounds(1);
    expect(round1.pot).to.equal(200_000_000n);
    expect(round1.shortfall).to.equal(100_000_000n);

    await time.setNextBlockTimestamp(round1.resolutionDeadline + 1n);
    await expect(fixture.committee.connect(fixture.outsider).dissolveCommittee())
      .to.emit(fixture.committee, "CommitteeDissolved")
      .withArgs(1, 100_000_000n, 1);

    // m1 receives 100 resolved collateral + 100 forfeitedPool = 200; m2 & m3 forfeit their 50 each
    expect(await fixture.committee.refundableBalance(m1.address)).to.equal(200_000_000n);
    expect(await fixture.committee.refundableBalance(m2.address)).to.equal(0n);
    expect(await fixture.committee.refundableBalance(m3.address)).to.equal(0n);
    for (const m of [m1, m2, m3]) {
      expect(await fixture.committee.defaultCount(m.address)).to.equal(2n);
      expect(await fixture.committee.isDefaulted(m.address)).to.equal(false);
    }

    await expectFinancialInvariant(fixture);

    await fixture.committee.connect(m1).withdrawExitBalances();
    expect(await fixture.committee.totalTrackedLiability()).to.equal(0n);
  });

  it("uses Tier 2 fallback when all non-defaulted members already received payouts", async function () {
    // 3 members, K = 150 (1.5 * C)
    const fixture = await deployCommittee(3, 150_000_000n);
    const [m1, m2, m3] = fixture.members;

    // Round 0: all contribute -> M1 gets 300
    await contribute(fixture, [0, 1, 2]);
    await fixture.committee.connect(m1).claimPayout();

    // Round 1: M3 misses (covered -> 50 left) -> M2 gets 300
    await contribute(fixture, [0, 1]);
    await settleAfterDeadline(fixture);
    await fixture.committee.connect(m2).claimPayout();

    // Round 2: M1 & M2 contribute 100 cash; M3 misses (50 slashed, 50 shortfall).
    // M3 is excluded (defaulted); M1 & M2 both have hasReceivedPayout == true (Tier 1 empty -> Tier 2: {M1, M2}).
    await contribute(fixture, [0, 1]);
    await settleAfterDeadline(fixture);

    const round2 = await fixture.committee.rounds(2);
    await time.setNextBlockTimestamp(round2.resolutionDeadline + 1n);

    await expect(fixture.committee.connect(fixture.outsider).dissolveCommittee())
      .to.emit(fixture.committee, "CommitteeDissolved")
      .withArgs(2, 50_000_000n, 2);

    // 50_000_000 / 2 = 25_000_000 each + 100_000_000 cash = 125_000_000 each
    expect(await fixture.committee.refundableBalance(m1.address)).to.equal(125_000_000n);
    expect(await fixture.committee.refundableBalance(m2.address)).to.equal(125_000_000n);
    expect(await fixture.committee.refundableBalance(m3.address)).to.equal(0n);
    await expectFinancialInvariant(fixture);
  });

  it("reverts withdrawExitBalances atomically when ERC-20 transfer fails", async function () {
    const fixture = await setupFiveMemberExampleAPaused();
    const [, , m3] = fixture.members;
    const round = await fixture.committee.rounds(2);

    await time.setNextBlockTimestamp(round.resolutionDeadline + 1n);
    await fixture.committee.connect(fixture.outsider).dissolveCommittee();

    const lockedBefore = await fixture.committee.lockedCollateral(m3.address);
    const refundBefore = await fixture.committee.refundableBalance(m3.address);
    const liabilityBefore = await fixture.committee.totalTrackedLiability();

    // Simulate token transfer failure by zeroing MockUSDC._balances[committeeAddress] (OZ ERC20 slot 0)
    const mockUsdcAddress = await fixture.mockUsdc.getAddress();
    const balanceSlot = ethers.solidityPackedKeccak256(
      ["uint256", "uint256"],
      [BigInt(fixture.committeeAddress), 0n],
    );
    await setStorageAt(mockUsdcAddress, balanceSlot, ethers.zeroPadValue("0x00", 32));

    await expect(
      fixture.committee.connect(m3).withdrawExitBalances(),
    ).to.be.revertedWithCustomError(fixture.mockUsdc, "ERC20InsufficientBalance");

    expect(await fixture.committee.lockedCollateral(m3.address)).to.equal(lockedBefore);
    expect(await fixture.committee.refundableBalance(m3.address)).to.equal(refundBefore);
    expect(await fixture.committee.totalTrackedLiability()).to.equal(liabilityBefore);
  });
});
