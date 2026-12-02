// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Hedera's native tokens (HTS) can only be held by an account that has been associated with them.
///         A contract associates itself by calling the HTS system contract at 0x167.
abstract contract HtsAssociate {
    address private constant HTS = address(0x167);
    int64 private constant SUCCESS = 22;
    int64 private constant ALREADY_ASSOCIATED = 194;

    event TokenAssociated(address indexed token);

    error AssociationFailed(address token, int64 responseCode);

    /// @notice Let this contract hold `tokens`. Anyone may call it: it only costs the caller fees.
    function associate(address[] calldata tokens) external {
        for (uint256 i; i < tokens.length; ++i) {
            (bool ok, bytes memory ret) =
                HTS.call(abi.encodeWithSignature("associateToken(address,address)", address(this), tokens[i]));
            int64 rc = ok && ret.length >= 32 ? abi.decode(ret, (int64)) : int64(-1);
            if (rc != SUCCESS && rc != ALREADY_ASSOCIATED) revert AssociationFailed(tokens[i], rc);
            emit TokenAssociated(tokens[i]);
        }
    }
}
