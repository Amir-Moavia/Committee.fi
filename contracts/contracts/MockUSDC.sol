// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title MockUSDC
 * @notice Testnet ERC-20 token (6 decimals) for Committee.fi on Avalanche Fuji.
 * @dev Implements standard ERC-20 approve/transferFrom without EIP-2612 permit
 *      and provides an uncapped, cooldown-free testnet faucet of 1,000 mUSDC per call.
 */
contract MockUSDC is ERC20 {
    uint8 private constant TOKEN_DECIMALS = 6;
    uint256 public constant FAUCET_AMOUNT = 1_000 * (10 ** TOKEN_DECIMALS);

    /// @notice Emitted whenever a user mints testnet tokens from the faucet.
    event FaucetMinted(address indexed recipient, uint256 amount);

    /// @notice Initializes the MockUSDC ERC-20 token with zero initial supply.
    constructor() ERC20("MockUSDC", "mUSDC") {}

    /**
     * @notice Returns 6 decimals to match USDC base-unit precision.
     */
    function decimals() public pure override returns (uint8) {
        return TOKEN_DECIMALS;
    }

    /**
     * @notice Mints exactly 1,000 whole mUSDC (1_000_000_000 base units) to the caller.
     * @dev Intentionally has no cooldown or per-wallet mint cap for testnet usability.
     */
    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
        emit FaucetMinted(msg.sender, FAUCET_AMOUNT);
    }
}
