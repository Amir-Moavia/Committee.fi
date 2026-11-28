import { expect } from "chai";
import { ethers } from "hardhat";
import { MockUSDC } from "../typechain-types";

describe("MockUSDC", function () {
  const EXPECTED_DECIMALS = 6;
  const EXPECTED_FAUCET_AMOUNT = 1_000_000_000n; // 1,000 * 10^6

  async function deployMockUsdcFixture() {
    const [deployer, alice, bob] = await ethers.getSigners();
    const MockUSDCFactory = await ethers.getContractFactory("MockUSDC");
    const mockUsdc = (await MockUSDCFactory.deploy()) as unknown as MockUSDC;
    await mockUsdc.waitForDeployment();
    return { mockUsdc, deployer, alice, bob };
  }

  describe("Metadata & Initial Supply", function () {
    it("has name 'MockUSDC' and symbol 'mUSDC'", async function () {
      const { mockUsdc } = await deployMockUsdcFixture();
      expect(await mockUsdc.name()).to.equal("MockUSDC");
      expect(await mockUsdc.symbol()).to.equal("mUSDC");
    });

    it("uses exactly 6 decimals", async function () {
      const { mockUsdc } = await deployMockUsdcFixture();
      expect(await mockUsdc.decimals()).to.equal(EXPECTED_DECIMALS);
      expect(await mockUsdc.FAUCET_AMOUNT()).to.equal(ethers.parseUnits("1000", EXPECTED_DECIMALS));
      expect(await mockUsdc.FAUCET_AMOUNT()).to.equal(EXPECTED_FAUCET_AMOUNT);
    });

    it("starts with zero initial supply and zero balances", async function () {
      const { mockUsdc, deployer, alice, bob } = await deployMockUsdcFixture();
      expect(await mockUsdc.totalSupply()).to.equal(0n);
      expect(await mockUsdc.balanceOf(deployer.address)).to.equal(0n);
      expect(await mockUsdc.balanceOf(alice.address)).to.equal(0n);
      expect(await mockUsdc.balanceOf(bob.address)).to.equal(0n);
    });
  });

  describe("Faucet", function () {
    it("mints exactly 1,000 mUSDC (1_000_000_000 base units) per call", async function () {
      const { mockUsdc, alice } = await deployMockUsdcFixture();

      await expect(mockUsdc.connect(alice).faucet())
        .to.emit(mockUsdc, "Transfer")
        .withArgs(ethers.ZeroAddress, alice.address, EXPECTED_FAUCET_AMOUNT)
        .and.to.emit(mockUsdc, "FaucetMinted")
        .withArgs(alice.address, EXPECTED_FAUCET_AMOUNT);

      expect(await mockUsdc.balanceOf(alice.address)).to.equal(EXPECTED_FAUCET_AMOUNT);
      expect(await mockUsdc.totalSupply()).to.equal(EXPECTED_FAUCET_AMOUNT);
    });

    it("allows multiple consecutive faucet calls by the same wallet without cooldown or cap", async function () {
      const { mockUsdc, alice } = await deployMockUsdcFixture();

      await mockUsdc.connect(alice).faucet();
      await mockUsdc.connect(alice).faucet();
      await mockUsdc.connect(alice).faucet();

      expect(await mockUsdc.balanceOf(alice.address)).to.equal(3n * EXPECTED_FAUCET_AMOUNT);
      expect(await mockUsdc.totalSupply()).to.equal(3n * EXPECTED_FAUCET_AMOUNT);
    });

    it("tracks independent balances and exact totalSupply across multiple callers", async function () {
      const { mockUsdc, alice, bob } = await deployMockUsdcFixture();

      await mockUsdc.connect(alice).faucet();
      await mockUsdc.connect(bob).faucet();
      await mockUsdc.connect(bob).faucet();

      expect(await mockUsdc.balanceOf(alice.address)).to.equal(EXPECTED_FAUCET_AMOUNT);
      expect(await mockUsdc.balanceOf(bob.address)).to.equal(2n * EXPECTED_FAUCET_AMOUNT);
      expect(await mockUsdc.totalSupply()).to.equal(3n * EXPECTED_FAUCET_AMOUNT);
    });
  });

  describe("Standard ERC-20 Transfers & Approvals", function () {
    it("supports standard approve and transferFrom with 6-decimal amounts", async function () {
      const { mockUsdc, alice, bob } = await deployMockUsdcFixture();
      const contribution = ethers.parseUnits("100", EXPECTED_DECIMALS);

      await mockUsdc.connect(alice).faucet();
      await mockUsdc.connect(alice).approve(bob.address, contribution);
      expect(await mockUsdc.allowance(alice.address, bob.address)).to.equal(contribution);

      await mockUsdc.connect(bob).transferFrom(alice.address, bob.address, contribution);
      expect(await mockUsdc.balanceOf(alice.address)).to.equal(
        EXPECTED_FAUCET_AMOUNT - contribution,
      );
      expect(await mockUsdc.balanceOf(bob.address)).to.equal(contribution);
    });
  });
});
