import { expect } from "chai";
import hre from "hardhat";
import ozPackage from "@openzeppelin/contracts/package.json";

describe("Phase 0: Hardhat & OpenZeppelin Environment Smoke Check", function () {
  it("configures Solidity compiler ^0.8.24 and Avalanche Fuji network", function () {
    const compilers = hre.config.solidity.compilers;
    expect(compilers.length).to.be.greaterThan(0);
    expect(compilers[0].version).to.equal("0.8.24");
    expect(hre.config.networks.fuji.chainId).to.equal(43113);
  });

  it("resolves OpenZeppelin Contracts v5", function () {
    expect(ozPackage.name).to.equal("@openzeppelin/contracts");
    expect(ozPackage.version.startsWith("5.")).to.equal(true);
  });

  it("provides local Hardhat ethers signers and 6-decimal BigInt precision", async function () {
    const signers = await hre.ethers.getSigners();
    expect(signers.length).to.be.greaterThanOrEqual(5);

    const oneHundredUsdc = hre.ethers.parseUnits("100", 6);
    expect(oneHundredUsdc).to.equal(100_000_000n);
  });
});
