// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockTUSD8
/// @notice A stand-in for the real tUSD8 token, for local tests only.
/// @dev The one thing this mock must get right is `decimals() == 6`. A mock that
///      returns the ERC20 default of 18 would let every amount in the test suite
///      be wrong by 10^12 and still pass, which is exactly the bug the suite is
///      supposed to catch. Deployed tUSD8 lives at
///      0x456569838f1d43009A91ebA4263147Afd7233483 on Aevum testnet.
contract MockTUSD8 is ERC20 {
    constructor() ERC20("Test USD8", "tUSD8") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Unrestricted mint. Test-only: the real token has no such function.
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
