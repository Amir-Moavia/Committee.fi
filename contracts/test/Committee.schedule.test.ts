import { expect } from "chai";
import { ethers } from "hardhat";
import { setStorageAt } from "@nomicfoundation/hardhat-network-helpers";
import { Committee, MockUSDC } from "../typechain-types";

describe("Committee (Phase 1.6 Checkpoint 3A: Schedule Progression)", function () {
  const CONTRIBUTION = 100_000_000n;
  const COLLATERAL = 100_000_000n;
  const ROUND_DURATION = 86400;
  const IS_EXPELLED_STORAGE_SLOT = 7n;

  async function deployCommittee(memberCount = 3) {
    const signers = await ethers.getSigners();
    const members = signers.slice(1, memberCount + 1);
    const payoutOrder = members.map((member) => member.address);

    const MockUSDCFactory = await ethers.getContractFactory("MockUSDC");
    const mockUsdc = (await MockUSDCFactory.deploy()) as unknown as MockUSDC;
    await mockUsdc.waitForDeployment();

    for (const member of members) {
      await mockUsdc.connect(member).faucet();
    }

    const CommitteeFactory = await ethers.getContractFactory("Committee");
    const committee = (await CommitteeFactory.deploy(
      await mockUsdc.getAddress(),
      members[0].address,
      payoutOrder,
      payoutOrder,
      CONTRIBUTION,
      COLLATERAL,
      3600,
      ROUND_DURATION,
      43200,
    )) as unknown as Committee;
    await committee.waitForDeployment();

    const committeeAddress = await committee.getAddress();
    for (const member of members) {
      await mockUsdc.connect(member).approve(committeeAddress, COLLATERAL);
      await committee.connect(member).depositCollateral();
    }

    return { committee, mockUsdc, committeeAddress, members };
  }

  async function contributeAll(fixture: Awaited<ReturnType<typeof deployCommittee>>) {
    for (const member of fixture.members) {
      await fixture.mockUsdc.connect(member).approve(fixture.committeeAddress, CONTRIBUTION);
      await fixture.committee.connect(member).contribute();
    }
  }

  async function markExpelledForScheduleTest(
    fixture: Awaited<ReturnType<typeof deployCommittee>>,
    member: string,
  ) {
    // Expulsion execution is intentionally out of scope for this checkpoint. Set only the
    // existing flag after current-round contributions to exercise schedule progression in isolation.
    const mappingSlot = ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(
        ["address", "uint256"],
        [member, IS_EXPELLED_STORAGE_SLOT],
      ),
    );
    await setStorageAt(fixture.committeeAddress, mappingSlot, ethers.toBeHex(1n, 32));
  }

  it("advances normally when no scheduled recipients have been expelled", async function () {
    const fixture = await deployCommittee();
    await contributeAll(fixture);
    await fixture.committee.settleRound();

    expect(await fixture.committee.status()).to.equal(1); // ACTIVE
    expect(await fixture.committee.currentRoundIndex()).to.equal(1);
    expect((await fixture.committee.rounds(0)).status).to.equal(3); // SETTLED
    expect((await fixture.committee.rounds(1)).status).to.equal(1); // ACTIVE
    expect((await fixture.committee.rounds(2)).status).to.equal(0); // PENDING
  });

  it("skips the next scheduled recipient when that member is expelled", async function () {
    const fixture = await deployCommittee();
    await contributeAll(fixture);
    await markExpelledForScheduleTest(fixture, fixture.members[1].address);

    await fixture.committee.settleRound();

    expect(await fixture.committee.currentRoundIndex()).to.equal(2);
    expect((await fixture.committee.rounds(0)).status).to.equal(3); // SETTLED
    expect((await fixture.committee.rounds(1)).status).to.equal(4); // SKIPPED_EXPELLED
    expect((await fixture.committee.rounds(1)).payoutExecuted).to.equal(false);
    expect((await fixture.committee.rounds(2)).status).to.equal(1); // ACTIVE
    expect(await fixture.committee.claimablePayout(fixture.members[1].address)).to.equal(0n);
  });

  it("skips multiple consecutive expelled scheduled recipients in original payout order", async function () {
    const fixture = await deployCommittee(5);
    await contributeAll(fixture);
    for (const member of fixture.members.slice(1, 4)) {
      await markExpelledForScheduleTest(fixture, member.address);
    }

    await fixture.committee.settleRound();

    expect(await fixture.committee.currentRoundIndex()).to.equal(4);
    for (const roundIndex of [1, 2, 3]) {
      expect((await fixture.committee.rounds(roundIndex)).status).to.equal(4); // SKIPPED_EXPELLED
    }
    expect((await fixture.committee.rounds(4)).recipient).to.equal(fixture.members[4].address);
    expect((await fixture.committee.rounds(4)).status).to.equal(1); // ACTIVE
  });

  it("keeps the current slot when a different member is expelled and preserves settled history", async function () {
    const fixture = await deployCommittee(4);
    await contributeAll(fixture);
    await fixture.committee.settleRound();
    const settledRoundBefore = await fixture.committee.rounds(0);

    await contributeAll(fixture);
    await markExpelledForScheduleTest(fixture, fixture.members[0].address);
    await fixture.committee.settleRound();

    const settledRoundAfter = await fixture.committee.rounds(0);
    expect(settledRoundAfter.status).to.equal(settledRoundBefore.status);
    expect(settledRoundAfter.recipient).to.equal(settledRoundBefore.recipient);
    expect(settledRoundAfter.pot).to.equal(settledRoundBefore.pot);
    expect(settledRoundAfter.payoutExecuted).to.equal(settledRoundBefore.payoutExecuted);
    expect((await fixture.committee.rounds(1)).status).to.equal(3); // Current slot SETTLED
    expect((await fixture.committee.rounds(2)).status).to.equal(1); // Next slot ACTIVE
    expect(await fixture.committee.currentRoundIndex()).to.equal(2);
    expect(await fixture.committee.claimablePayout(fixture.members[1].address)).to.equal(
      4n * CONTRIBUTION,
    );
  });

  it("completes when every remaining payout slot belongs to an expelled recipient", async function () {
    const fixture = await deployCommittee();
    await contributeAll(fixture);
    await markExpelledForScheduleTest(fixture, fixture.members[1].address);
    await markExpelledForScheduleTest(fixture, fixture.members[2].address);

    await fixture.committee.settleRound();

    expect(await fixture.committee.status()).to.equal(3); // COMPLETED
    expect(await fixture.committee.currentRoundIndex()).to.equal(2);
    expect((await fixture.committee.rounds(0)).status).to.equal(3); // SETTLED
    expect((await fixture.committee.rounds(1)).status).to.equal(4); // SKIPPED_EXPELLED
    expect((await fixture.committee.rounds(2)).status).to.equal(4); // SKIPPED_EXPELLED
    expect(await fixture.committee.claimablePayout(fixture.members[0].address)).to.equal(
      3n * CONTRIBUTION,
    );
  });

  it("does not finalize or credit a payout to an expelled current recipient", async function () {
    const fixture = await deployCommittee();
    await contributeAll(fixture);
    await markExpelledForScheduleTest(fixture, fixture.members[0].address);

    await expect(fixture.committee.settleRound()).to.be.revertedWithCustomError(
      fixture.committee,
      "InvalidState",
    );

    expect(await fixture.committee.currentRoundIndex()).to.equal(0);
    expect((await fixture.committee.rounds(0)).status).to.equal(1); // ACTIVE
    expect((await fixture.committee.rounds(0)).payoutExecuted).to.equal(false);
    expect(await fixture.committee.claimablePayout(fixture.members[0].address)).to.equal(0n);
    expect((await fixture.committee.rounds(0)).pot).to.equal(3n * CONTRIBUTION);
  });

  it("does not repeat skipped-slot progression after the next round becomes active", async function () {
    const fixture = await deployCommittee(4);
    await contributeAll(fixture);
    await markExpelledForScheduleTest(fixture, fixture.members[1].address);
    await markExpelledForScheduleTest(fixture, fixture.members[2].address);
    await fixture.committee.settleRound();

    const activeRoundBefore = await fixture.committee.rounds(3);
    await expect(fixture.committee.settleRound()).to.be.revertedWithCustomError(
      fixture.committee,
      "ContributionsIncomplete",
    );

    expect(await fixture.committee.currentRoundIndex()).to.equal(3);
    expect(await fixture.committee.expelledMembersCount()).to.equal(0);
    expect((await fixture.committee.rounds(1)).status).to.equal(4);
    expect((await fixture.committee.rounds(2)).status).to.equal(4);
    expect((await fixture.committee.rounds(3)).status).to.equal(activeRoundBefore.status);
    expect((await fixture.committee.rounds(3)).startedAt).to.equal(activeRoundBefore.startedAt);
    expect((await fixture.committee.rounds(3)).deadline).to.equal(activeRoundBefore.deadline);
  });
});
