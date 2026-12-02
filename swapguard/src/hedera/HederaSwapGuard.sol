// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SwapGuard} from "../SwapGuard.sol";
import {ISwapVenue} from "../interfaces/ISwapVenue.sol";
import {HtsAssociate} from "./HtsAssociate.sol";

/// @notice SwapGuard on Hedera: the same rules, plus `associate` so the vault can hold native HTS tokens.
contract HederaSwapGuard is SwapGuard, HtsAssociate {
    constructor(ISwapVenue venue_) SwapGuard(venue_) {}
}
