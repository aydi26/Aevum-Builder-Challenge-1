// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title AevumConstants
/// @notice Chain-level constants for the Aevum testnet (official testnet of QDay.io),
///         verified live against the node. Shared so no contract re-literals an address.
/// @dev tUSD8 uses 6 decimals, NOT 18. `1 tUSD8 == 1_000_000` base units. Using
///      `1 ether` for a tUSD8 amount overstates it by 10^12 — the most common bug in
///      this challenge. Always go through {toUnits} or {ONE_TUSD8}.
library AevumConstants {
    /// @notice Thrown when a cents component is not in the range [0, 99].
    error CentsOutOfRange(uint256 cents);

    /// @notice Aevum testnet chain id.
    uint256 internal constant CHAIN_ID = 44005;

    /// @notice tUSD8 — the challenge test stablecoin (ERC-20).
    address internal constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    /// @notice tUSD8 decimals, read from the deployed token.
    uint8 internal constant TUSD8_DECIMALS = 6;

    /// @notice One whole tUSD8 in base units.
    uint256 internal constant ONE_TUSD8 = 10 ** uint256(TUSD8_DECIMALS);

    /// @notice Convert a whole-plus-cents amount into tUSD8 base units.
    /// @param whole Whole units of tUSD8 (e.g. 12 for $12.34).
    /// @param cents Hundredths of a unit, 0-99 (e.g. 34 for $12.34).
    /// @return Base-unit amount suitable for ERC-20 calls.
    /// @dev The cents term multiplies before it divides. `ONE_TUSD8 / 100` is exact
    ///      (10^6 / 100 = 10^4) so both orderings give the same answer here, but
    ///      dividing first is the shape static analysis flags as precision loss —
    ///      and it would genuinely be, for any token whose decimals fell below 2.
    ///      Writing it in the safe order costs nothing and removes a finding a
    ///      reviewer would otherwise have to re-derive as a false positive.
    function toUnits(uint256 whole, uint256 cents) internal pure returns (uint256) {
        if (cents > 99) revert CentsOutOfRange(cents);
        return whole * ONE_TUSD8 + (cents * ONE_TUSD8) / 100;
    }
}
