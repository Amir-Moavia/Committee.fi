import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { Committee, MockUSDC } from "../typechain-types";

describe("Committee (Phase 1.2 Foundation)", function () {
  const CONTRIBUTION = 100_000_000n; // 100 mUSDC (6 decimals)
  const COLLATERAL = 200_000_000n; // 200 mUSDC (2x C, full coverage for 3-member committee: (N - 1) * C)
  const FUNDING_DURATION = 3600; // 1 hour
  const ROUND_DURATION = 86400; // 1 day
  const RESOLUTION_DURATION = 43200; // 12 hours

  async function deployBaseFixture() {
    const [deployer, alice, bob, carol, dave, outsider] = await ethers.getSigners();
    const MockUSDCFactory = await ethers.getContractFactory("MockUSDC");
    const mockUsdc = (await MockUSDCFactory.deploy()) as unknown as MockUSDC;
    await mockUsdc.waitForDeployment();

    // Mint 1,000 mUSDC to each member + outsider
    for (const signer of [alice, bob, carol, dave, outsider]) {
      await mockUsdc.connect(signer).faucet();
    }

    const CommitteeFactory = await ethers.getContractFactory("Committee");
    const members = [alice.address, bob.address, carol.address];
    const payoutOrder = [carol.address, alice.address, bob.address];

    return {
      mockUsdc,
      CommitteeFactory,
      deployer,
      alice,
      bob,
      carol,
      dave,
      outsider,
      members,
      payoutOrder,
    };
  }

  async function deployDefaultCommittee() {
    const base = await deployBaseFixture();
    const committee = (await base.CommitteeFactory.deploy(
      await base.mockUsdc.getAddress(),
      base.alice.address,
      base.members,
      base.payoutOrder,
      CONTRIBUTION,
      COLLATERAL,
      FUNDING_DURATION,
      ROUND_DURATION,
      RESOLUTION_DURATION,
    )) as unknown as Committee;
    await committee.waitForDeployment();
    return { ...base, committee };
  }

  describe("Constructor & Initialization Validation", function () {
    it("forwards explicit _creator instead of using msg.sender and registers payout order", async function () {
      const { mockUsdc, CommitteeFactory, deployer, alice, members, payoutOrder } =
        await deployBaseFixture();

      // Deploy from `deployer` (simulating CommitteeFactory) while forwarding `alice` as _creator
      const committee = (await CommitteeFactory.connect(deployer).deploy(
        await mockUsdc.getAddress(),
        alice.address,
        members,
        payoutOrder,
        CONTRIBUTION,
        COLLATERAL,
        FUNDING_DURATION,
        ROUND_DURATION,
        RESOLUTION_DURATION,
      )) as unknown as Committee;

      expect(await committee.creator()).to.equal(alice.address);
      expect(await committee.creator()).to.not.equal(deployer.address);
      expect(await committee.memberCount()).to.equal(3);
      expect(await committee.activeMemberCount()).to.equal(3);
      expect(await committee.status()).to.equal(0); // FUNDING

      const summary = await committee.getCommitteeSummary();
      expect(summary.payoutOrder_).to.deep.equal(payoutOrder);

      for (let i = 0; i < payoutOrder.length; i++) {
        const roundState = await committee.getRoundState(i);
        expect(roundState.recipient).to.equal(payoutOrder[i]);
        expect(roundState.roundStatus).to.equal(0); // PENDING
      }
    });

    it("rejects zero token, zero creator, and creator not in members", async function () {
      const { mockUsdc, CommitteeFactory, outsider, alice, members, payoutOrder } =
        await deployBaseFixture();
      const tokenAddr = await mockUsdc.getAddress();

      await expect(
        CommitteeFactory.deploy(
          ethers.ZeroAddress,
          alice.address,
          members,
          payoutOrder,
          CONTRIBUTION,
          COLLATERAL,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidToken");

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          ethers.ZeroAddress,
          members,
          payoutOrder,
          CONTRIBUTION,
          COLLATERAL,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "ZeroAddress");

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          outsider.address,
          members,
          payoutOrder,
          CONTRIBUTION,
          COLLATERAL,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "CreatorNotMember");
    });

    it("rejects memberCount < 3 or > 5, zero member address, and duplicate members", async function () {
      const { mockUsdc, CommitteeFactory, alice, bob, carol, dave, outsider } =
        await deployBaseFixture();
      const tokenAddr = await mockUsdc.getAddress();

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          [alice.address, bob.address],
          [alice.address, bob.address],
          CONTRIBUTION,
          CONTRIBUTION,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidMemberCount");

      const sixMembers = [
        alice.address,
        bob.address,
        carol.address,
        dave.address,
        outsider.address,
        ethers.Wallet.createRandom().address,
      ];
      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          sixMembers,
          sixMembers,
          CONTRIBUTION,
          CONTRIBUTION,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidMemberCount");

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          [alice.address, ethers.ZeroAddress, carol.address],
          [alice.address, ethers.ZeroAddress, carol.address],
          CONTRIBUTION,
          CONTRIBUTION,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "ZeroAddress");

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          [alice.address, bob.address, alice.address],
          [alice.address, bob.address, alice.address],
          CONTRIBUTION,
          CONTRIBUTION,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "DuplicateMember");
    });

    it("rejects invalid payoutOrder permutations (length mismatch, outsider, duplicate)", async function () {
      const { mockUsdc, CommitteeFactory, alice, bob, outsider, members } =
        await deployBaseFixture();
      const tokenAddr = await mockUsdc.getAddress();

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          [alice.address, bob.address],
          CONTRIBUTION,
          COLLATERAL,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidPayoutOrder");

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          [alice.address, bob.address, outsider.address],
          CONTRIBUTION,
          COLLATERAL,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidPayoutOrder");

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          [alice.address, bob.address, alice.address],
          CONTRIBUTION,
          COLLATERAL,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidPayoutOrder");
    });

    it("rejects invalid contribution, collateral bounds, and duration bounds", async function () {
      const { mockUsdc, CommitteeFactory, alice, members, payoutOrder } = await deployBaseFixture();
      const tokenAddr = await mockUsdc.getAddress();

      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          payoutOrder,
          0n,
          COLLATERAL,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidContributionAmount");

      // Below 1 * C
      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          payoutOrder,
          CONTRIBUTION,
          CONTRIBUTION - 1n,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidCollateralAmount");

      // Above (N - 1) * C = 2 * C for N = 3
      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          payoutOrder,
          CONTRIBUTION,
          2n * CONTRIBUTION + 1n,
          FUNDING_DURATION,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidCollateralAmount");

      // Duration < 60s
      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          payoutOrder,
          CONTRIBUTION,
          COLLATERAL,
          59,
          ROUND_DURATION,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidDuration");

      // Duration > 365 days
      await expect(
        CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          payoutOrder,
          CONTRIBUTION,
          COLLATERAL,
          FUNDING_DURATION,
          365 * 86400 + 1,
          RESOLUTION_DURATION,
        ),
      ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidDuration");
    });

    it("accepts minimum valid collateral (K = C) and maximum valid collateral (K = (N - 1) * C)", async function () {
      const { mockUsdc, CommitteeFactory, alice, members, payoutOrder } = await deployBaseFixture();
      const tokenAddr = await mockUsdc.getAddress();

      const minCommittee = (await CommitteeFactory.deploy(
        tokenAddr,
        alice.address,
        members,
        payoutOrder,
        CONTRIBUTION,
        CONTRIBUTION,
        FUNDING_DURATION,
        ROUND_DURATION,
        RESOLUTION_DURATION,
      )) as unknown as Committee;
      expect(await minCommittee.collateralAmount()).to.equal(CONTRIBUTION);

      const maxCollateral = 2n * CONTRIBUTION; // (3 - 1) * C
      const maxCommittee = (await CommitteeFactory.deploy(
        tokenAddr,
        alice.address,
        members,
        payoutOrder,
        CONTRIBUTION,
        maxCollateral,
        FUNDING_DURATION,
        ROUND_DURATION,
        RESOLUTION_DURATION,
      )) as unknown as Committee;
      expect(await maxCommittee.collateralAmount()).to.equal(maxCollateral);
    });

    it("enforces exact duration boundaries (59s rejected, 60s and 365d accepted, 365d+1s rejected) for all three durations", async function () {
      const { mockUsdc, CommitteeFactory, alice, members, payoutOrder } = await deployBaseFixture();
      const tokenAddr = await mockUsdc.getAddress();
      const minDur = 60;
      const maxDur = 365 * 86400;

      const cases: Array<{
        name: string;
        buildArgs: (val: number) => [number, number, number];
      }> = [
        { name: "fundingDuration", buildArgs: (v) => [v, ROUND_DURATION, RESOLUTION_DURATION] },
        { name: "roundDuration", buildArgs: (v) => [FUNDING_DURATION, v, RESOLUTION_DURATION] },
        { name: "resolutionDuration", buildArgs: (v) => [FUNDING_DURATION, ROUND_DURATION, v] },
      ];

      for (const { buildArgs } of cases) {
        await expect(
          CommitteeFactory.deploy(
            tokenAddr,
            alice.address,
            members,
            payoutOrder,
            CONTRIBUTION,
            COLLATERAL,
            ...buildArgs(minDur - 1),
          ),
        ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidDuration");

        const minOk = (await CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          payoutOrder,
          CONTRIBUTION,
          COLLATERAL,
          ...buildArgs(minDur),
        )) as unknown as Committee;
        expect(await minOk.status()).to.equal(0);

        const maxOk = (await CommitteeFactory.deploy(
          tokenAddr,
          alice.address,
          members,
          payoutOrder,
          CONTRIBUTION,
          COLLATERAL,
          ...buildArgs(maxDur),
        )) as unknown as Committee;
        expect(await maxOk.status()).to.equal(0);

        await expect(
          CommitteeFactory.deploy(
            tokenAddr,
            alice.address,
            members,
            payoutOrder,
            CONTRIBUTION,
            COLLATERAL,
            ...buildArgs(maxDur + 1),
          ),
        ).to.be.revertedWithCustomError(CommitteeFactory, "InvalidDuration");
      }
    });
  });

  describe("Initial Collateral Deposits & Funding Activation", function () {
    it("accepts collateral deposits, tracks liabilities, and auto-activates Round 0 on N-th deposit", async function () {
      const { mockUsdc, committee, alice, bob, carol } = await deployDefaultCommittee();
      const committeeAddr = await committee.getAddress();

      await mockUsdc.connect(alice).approve(committeeAddr, COLLATERAL);
      await expect(committee.connect(alice).depositCollateral())
        .to.emit(committee, "CollateralDeposited")
        .withArgs(alice.address, COLLATERAL, 1);

      expect(await committee.lockedCollateral(alice.address)).to.equal(COLLATERAL);
      expect(await committee.totalTrackedLiability()).to.equal(COLLATERAL);
      expect(await committee.status()).to.equal(0); // Still FUNDING

      await mockUsdc.connect(bob).approve(committeeAddr, COLLATERAL);
      await committee.connect(bob).depositCollateral();

      await mockUsdc.connect(carol).approve(committeeAddr, COLLATERAL);
      await expect(committee.connect(carol).depositCollateral())
        .to.emit(committee, "CollateralDeposited")
        .withArgs(carol.address, COLLATERAL, 3)
        .and.to.emit(committee, "CommitteeActivated");

      expect(await committee.status()).to.equal(1); // ACTIVE
      expect(await committee.totalTrackedLiability()).to.equal(3n * COLLATERAL);
      expect(await mockUsdc.balanceOf(committeeAddr)).to.equal(3n * COLLATERAL);

      const r0 = await committee.getRoundState(0);
      expect(r0.roundStatus).to.equal(1); // ACTIVE
      expect(r0.recipient).to.equal(carol.address);

      // Cannot deposit again once ACTIVE
      await expect(committee.connect(alice).depositCollateral()).to.be.revertedWithCustomError(
        committee,
        "InvalidState",
      );
    });

    it("rejects non-member deposit, duplicate deposit, and post-fundingDeadline deposit", async function () {
      const { mockUsdc, committee, alice, bob, outsider } = await deployDefaultCommittee();
      const committeeAddr = await committee.getAddress();

      await mockUsdc.connect(outsider).approve(committeeAddr, COLLATERAL);
      await expect(committee.connect(outsider).depositCollateral()).to.be.revertedWithCustomError(
        committee,
        "Unauthorized",
      );

      await mockUsdc.connect(alice).approve(committeeAddr, COLLATERAL * 2n);
      await committee.connect(alice).depositCollateral();
      await expect(committee.connect(alice).depositCollateral()).to.be.revertedWithCustomError(
        committee,
        "CollateralAlreadyDeposited",
      );

      await time.increase(FUNDING_DURATION + 1);
      await mockUsdc.connect(bob).approve(committeeAddr, COLLATERAL);
      await expect(committee.connect(bob).depositCollateral()).to.be.revertedWithCustomError(
        committee,
        "FundingDeadlineExpired",
      );
    });

    it("allows deposit at exact block.timestamp == fundingDeadline and rejects at fundingDeadline + 1", async function () {
      const { mockUsdc, committee, alice, bob } = await deployDefaultCommittee();
      const committeeAddr = await committee.getAddress();
      const deadline = await committee.fundingDeadline();

      // Approve before moving time so the approval transactions do not consume
      // the deadline or deadline + 1 block timestamps.
      await mockUsdc.connect(alice).approve(committeeAddr, COLLATERAL);
      await mockUsdc.connect(bob).approve(committeeAddr, COLLATERAL);

      await time.setNextBlockTimestamp(deadline);
      await expect(committee.connect(alice).depositCollateral())
        .to.emit(committee, "CollateralDeposited")
        .withArgs(alice.address, COLLATERAL, 1);

      await time.setNextBlockTimestamp(deadline + 1n);
      await expect(committee.connect(bob).depositCollateral()).to.be.revertedWithCustomError(
        committee,
        "FundingDeadlineExpired",
      );
    });
  });

  describe("Funding Cancellation & Exit Refunds", function () {
    it("allows creator to cancel before fundingDeadline and blocks non-creator before deadline", async function () {
      const { mockUsdc, committee, alice, bob, outsider } = await deployDefaultCommittee();
      const committeeAddr = await committee.getAddress();

      await mockUsdc.connect(bob).approve(committeeAddr, COLLATERAL);
      await committee.connect(bob).depositCollateral();

      await expect(committee.connect(outsider).cancelCommittee()).to.be.revertedWithCustomError(
        committee,
        "Unauthorized",
      );

      await expect(committee.connect(bob).cancelCommittee()).to.be.revertedWithCustomError(
        committee,
        "FundingDeadlineNotExpired",
      );

      await expect(committee.connect(alice).cancelCommittee()).to.emit(
        committee,
        "CommitteeCancelled",
      );
      expect(await committee.status()).to.equal(5); // CANCELLED
    });

    it("allows any member to cancel after fundingDeadline and refunds only depositors", async function () {
      const { mockUsdc, committee, alice, bob, carol, outsider } = await deployDefaultCommittee();
      const committeeAddr = await committee.getAddress();

      // Only bob deposits; alice & carol do not
      await mockUsdc.connect(bob).approve(committeeAddr, COLLATERAL);
      await committee.connect(bob).depositCollateral();

      // Unsolicited direct transfer into committee sits in untrackedSurplus
      const donation = 25_000_000n;
      await mockUsdc.connect(outsider).transfer(committeeAddr, donation);
      expect(await committee.untrackedSurplus()).to.equal(donation);

      // Cannot withdraw while FUNDING
      await expect(committee.connect(bob).withdrawExitBalances()).to.be.revertedWithCustomError(
        committee,
        "InvalidState",
      );

      await time.increase(FUNDING_DURATION + 1);
      await expect(committee.connect(carol).cancelCommittee()).to.emit(
        committee,
        "CommitteeCancelled",
      );

      const bobBalBefore = await mockUsdc.balanceOf(bob.address);
      await expect(committee.connect(bob).withdrawExitBalances())
        .to.emit(committee, "ExitBalanceWithdrawn")
        .withArgs(bob.address, COLLATERAL);
      expect(await mockUsdc.balanceOf(bob.address)).to.equal(bobBalBefore + COLLATERAL);
      expect(await committee.totalTrackedLiability()).to.equal(0n);

      // Repeat withdrawal reverts
      await expect(committee.connect(bob).withdrawExitBalances()).to.be.revertedWithCustomError(
        committee,
        "NothingToWithdraw",
      );

      // Members who never deposited receive zero refund
      await expect(committee.connect(alice).withdrawExitBalances()).to.be.revertedWithCustomError(
        committee,
        "NothingToWithdraw",
      );
      await expect(committee.connect(carol).withdrawExitBalances()).to.be.revertedWithCustomError(
        committee,
        "NothingToWithdraw",
      );

      // Untracked surplus remains intact
      expect(await mockUsdc.balanceOf(committeeAddr)).to.equal(donation);
      expect(await committee.untrackedSurplus()).to.equal(donation);
    });
  });
});
