// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockFeeToken
/// @notice A 6-decimal token that burns a fee on every transfer.
/// @dev tUSD8 is not fee-on-transfer, so this mock does not model the production
///      asset. It exists to prove a property of the vault: that it credits a hold
///      with what it *received* rather than what it was *asked* for, and so its
///      solvency invariant cannot be broken by a token that moves less than the
///      amount in its own calldata. A vault whose accounting trusts the token's
///      arithmetic has a latent hole; this is the test that there isn't one.
contract MockFeeToken is ERC20 {
    /// @notice Fee taken on each transfer, in basis points.
    uint256 public immutable feeBps;

    constructor(uint256 feeBps_) ERC20("Fee USD8", "fUSD8") {
        feeBps = feeBps_;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @dev Burns the fee instead of routing it anywhere, so the shortfall is
    ///      unambiguous: `balanceAfter - balanceBefore` is strictly less than the
    ///      requested amount, with no second recipient to confuse the accounting.
    function _update(address from, address to, uint256 value) internal override {
        if (from == address(0) || to == address(0) || feeBps == 0) {
            super._update(from, to, value);
            return;
        }
        uint256 fee = (value * feeBps) / 10_000;
        super._update(from, address(0), fee);
        super._update(from, to, value - fee);
    }
}
