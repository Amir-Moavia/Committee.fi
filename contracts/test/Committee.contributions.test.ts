import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { Committee, MockUSDC } from "../typechain-types";

describe("Committee (Phase 1.3 Normal Contributions & Settlement)", function () {
  const CONTRIBUTION = 100_000_000n;
  const COLLATERAL = 200_000_000n;
  const ROUND_DURATION = 86400;

  async function activateCommittee() {
    const [alice, bob, carol, outsider] = await ethers.getSigners();
    const MockUSDCFactory = await ethers.getContractFactory("MockUSDC");
    const mockUsdc = (await MockUSDCFactory.deploy()) as unknown as MockUSDC;
    await mockUsdc.waitForDeployment();

    for (const signer of [alice, bob, carol, outsider]) {
      await mockUsdc.connect(signer).faucet();
    }

    const CommitteeFactory = await ethers.getContractFactory("Committee");
    const members = [alice.address, bob.address, carol.address];
    const payoutOrder = [carol.address, alice.address, bob.address];
    const committee = (await CommitteeFactory.deploy(
      await mockUsdc.getAddress(),
      alice.address,
      members,
      payoutOrder,
      CONTRIBUTION,
      COLLATERAL,
      3600,
      ROUND_DURATION,
      43200,
    )) as unknown as Committee;
    await committee.waitForDeployment();

    const committeeAddress = await committee.getAddress();
    for (const signer of [alice, bob, carol]) {
      await mockUsdc.connect(signer).approve(committeeAddress, COLLATERAL);
      await committee.connect(signer).depositCollateral();
    }

    return { mockUsdc, committee, committeeAddress, alice, bob, carol, outsider };
  }

  async function contributeAll(fixture: Awaited<ReturnType<typeof activateCommittee>>) {
    const { mockUsdc, committee, committeeAddress, alice, bob, carol } = fixture;
    for (const signer of [alice, bob, carol]) {
      await mockUsdc.connect(signer).approve(committeeAddress, CONTRIBUTION);
      await committee.connect(signer).contribute();
    }
  }

  it("records valid contributions, exact pot, and liability solvency", async function () {
    const fixture = await activateCommittee();
    const { mockUsdc, committee, committeeAddress, alice, bob, carol } = fixture;

    await mockUsdc.connect(alice).approve(committeeAddress, CONTRIBUTION);
    await expect(committee.connect(alice).contribute())
      .to.emit(committee, "ContributionMade")
      .withArgs(alice.address, 0, CONTRIBUTION);

    expect(await committee.hasContributed(0, alice.address)).to.equal(true);
    expect(await committee.unallocatedCash(0, alice.address)).to.equal(CONTRIBUTION);
    expect(await committee.totalTrackedLiability()).to.equal(3n * COLLATERAL + CONTRIBUTION);
    expect(await mockUsdc.balanceOf(committeeAddress)).to.equal(3n * COLLATERAL + CONTRIBUTION);

    await mockUsdc.connect(bob).approve(committeeAddress, CONTRIBUTION);
    await committee.connect(bob).contribute();
    await mockUsdc.connect(carol).approve(committeeAddress, CONTRIBUTION);
    await committee.connect(carol).contribute();

    const round = await committee.getRoundState(0);
    expect(round.pot).to.equal((await committee.activeMemberCount()) * CONTRIBUTION);
    for (const member of [alice, bob, carol]) {
      expect(await committee.hasContributed(0, member.address)).to.equal(true);
      expect(await committee.unallocatedCash(0, member.address)).to.equal(CONTRIBUTION);
    }
    expect(await committee.totalTrackedLiability()).to.equal(3n * COLLATERAL + 3n * CONTRIBUTION);
    expect(await mockUsdc.balanceOf(committeeAddress)).to.equal(
      await committee.totalTrackedLiability(),
    );
  });

  it("rejects insufficient approval, non-members, duplicates, and expired contributions", async function () {
    const fixture = await activateCommittee();
    const { mockUsdc, committee, committeeAddress, alice, bob, outsider } = fixture;

    await mockUsdc.connect(alice).approve(committeeAddress, CONTRIBUTION - 1n);
    await expect(committee.connect(alice).contribute()).to.be.revertedWithCustomError(
      committee,
      "InsufficientAllowance",
    );

    await mockUsdc.connect(outsider).approve(committeeAddress, CONTRIBUTION);
    await expect(committee.connect(outsider).contribute()).to.be.revertedWithCustomError(
      committee,
      "Unauthorized",
    );

    await mockUsdc.connect(alice).approve(committeeAddress, CONTRIBUTION);
    await committee.connect(alice).contribute();
    await expect(committee.connect(alice).contribute()).to.be.revertedWithCustomError(
      committee,
      "AlreadyContributed",
    );

    const deadline = await committee.getRoundState(0).then((state) => state.deadline);
    await time.setNextBlockTimestamp(deadline + 1n);
    await mockUsdc.connect(bob).approve(committeeAddress, CONTRIBUTION);
    await expect(committee.connect(bob).contribute()).to.be.revertedWithCustomError(
      committee,
      "DeadlineExpired",
    );
  });

  it("accepts only the exact fixed transfer and tracks overapproval without overcharging", async function () {
    const fixture = await activateCommittee();
    const { mockUsdc, committee, committeeAddress, alice } = fixture;

    await mockUsdc.connect(alice).approve(committeeAddress, CONTRIBUTION * 2n);
    await committee.connect(alice).contribute();
    expect(await mockUsdc.allowance(alice.address, committeeAddress)).to.equal(CONTRIBUTION);
    expect(await committee.unallocatedCash(0, alice.address)).to.equal(CONTRIBUTION);
  });

  it("accepts a contribution at the exact round deadline", async function () {
    const { mockUsdc, committee, committeeAddress, alice } = await activateCommittee();
    const { deadline } = await committee.getRoundState(0);

    await mockUsdc.connect(alice).approve(committeeAddress, CONTRIBUTION);
    await time.setNextBlockTimestamp(deadline);
    await expect(committee.connect(alice).contribute())
      .to.emit(committee, "ContributionMade")
      .withArgs(alice.address, 0, CONTRIBUTION);
  });

  it("rejects a contribution at round deadline plus one second", async function () {
    const { mockUsdc, committee, committeeAddress, alice } = await activateCommittee();
    const { deadline } = await committee.getRoundState(0);

    await mockUsdc.connect(alice).approve(committeeAddress, CONTRIBUTION);
    await time.setNextBlockTimestamp(deadline + 1n);
    await expect(committee.connect(alice).contribute()).to.be.revertedWithCustomError(
      committee,
      "DeadlineExpired",
    );
  });

  it("rolls back contribution state when the token transfer fails", async function () {
    const { mockUsdc, committee, committeeAddress, alice, outsider } = await activateCommittee();
    const aliceBalance = await mockUsdc.balanceOf(alice.address);

    await mockUsdc.connect(alice).transfer(outsider.address, aliceBalance);
    await mockUsdc.connect(alice).approve(committeeAddress, CONTRIBUTION);

    const liabilityBefore = await committee.totalTrackedLiability();
    const potBefore = (await committee.rounds(0)).pot;
    const paidCountBefore = (await committee.rounds(0)).paidCount;

    await expect(committee.connect(alice).contribute()).to.be.revertedWithCustomError(
      mockUsdc,
      "ERC20InsufficientBalance",
    );

    expect(await committee.hasContributed(0, alice.address)).to.equal(false);
    expect((await committee.rounds(0)).pot).to.equal(potBefore);
    expect((await committee.rounds(0)).paidCount).to.equal(paidCountBefore);
    expect(await committee.unallocatedCash(0, alice.address)).to.equal(0n);
    expect(await committee.totalTrackedLiability()).to.equal(liabilityBefore);
  });

  it("settles the gross pot by crediting payout and reallocating liability", async function () {
    const fixture = await activateCommittee();
    const { mockUsdc, committee, committeeAddress, alice, bob, carol } = fixture;

    await contributeAll(fixture);
    const liabilityBeforeSettlement = await committee.totalTrackedLiability();
    await expect(committee.connect(bob).settleRound())
      .to.emit(committee, "RoundSettled")
      .withArgs(0, carol.address, 3n * CONTRIBUTION, 0n, 3n * CONTRIBUTION);

    expect(await committee.currentRoundIndex()).to.equal(1);
    expect(await committee.status()).to.equal(1); // ACTIVE
    expect(await committee.claimablePayout(carol.address)).to.equal(3n * CONTRIBUTION);
    expect(await committee.hasReceivedPayout(carol.address)).to.equal(true);
    expect(await committee.totalTrackedLiability()).to.equal(liabilityBeforeSettlement);
    expect(await mockUsdc.balanceOf(committeeAddress)).to.equal(
      await committee.totalTrackedLiability(),
    );

    const round = await committee.getRoundState(0);
    expect(round.roundStatus).to.equal(3); // SETTLED
    expect(round.pot).to.equal(0n);
    expect(round.settledMemberCount).to.equal(3);
    expect(await committee.unallocatedCash(0, alice.address)).to.equal(0n);
  });

  it("advances each round and completes after the final payout", async function () {
    const fixture = await activateCommittee();
    const { mockUsdc, committee, committeeAddress, alice, bob, carol } = fixture;

    for (let roundIndex = 0; roundIndex < 3; roundIndex++) {
      for (const signer of [alice, bob, carol]) {
        await mockUsdc.connect(signer).approve(committeeAddress, CONTRIBUTION);
        await committee.connect(signer).contribute();
      }
      await committee.connect(alice).settleRound();
    }

    expect(await committee.status()).to.equal(3); // COMPLETED
    expect(await committee.currentRoundIndex()).to.equal(2);
    expect(await committee.claimablePayout(carol.address)).to.equal(3n * CONTRIBUTION);
    expect(await committee.claimablePayout(alice.address)).to.equal(3n * CONTRIBUTION);
    expect(await committee.claimablePayout(bob.address)).to.equal(3n * CONTRIBUTION);

    expect(await mockUsdc.balanceOf(committeeAddress)).to.equal(
      await committee.totalTrackedLiability(),
    );

    for (const signer of [alice, bob, carol]) {
      await committee.connect(signer).claimPayout();
    }
    expect(await committee.totalTrackedLiability()).to.equal(3n * COLLATERAL);
  });

  it("rejects settlement until every active member contributes", async function () {
    const fixture = await activateCommittee();
    const { committee, mockUsdc, committeeAddress, alice, bob } = fixture;

    await mockUsdc.connect(alice).approve(committeeAddress, CONTRIBUTION);
    await committee.connect(alice).contribute();
    await mockUsdc.connect(bob).approve(committeeAddress, CONTRIBUTION);
    await committee.connect(bob).contribute();

    await expect(committee.connect(alice).settleRound()).to.be.revertedWithCustomError(
      committee,
      "ContributionsIncomplete",
    );
  });
});
