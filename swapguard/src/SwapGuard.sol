// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ISwapVenue} from "./interfaces/ISwapVenue.sol";

/// @title SwapGuard
/// @notice SpendShield for trading. An owner keeps tokens in a vault and lets AI agents trade them
///         inside limits the agent can't talk its way past.
///
///         owner ── deposit(token) ──▶ vault
///         owner ── grantSession(agent, expiry, slippage, sell limits, buy list) ──▶ vault
///         agent ── swap(owner, tokenIn, tokenOut, amountIn, minOut, ref) ──▶ vault ──▶ DEX ──▶ vault
///
///         The output of every swap lands back in the owner's vault. An agent can never send tokens
///         anywhere else, so the worst a hijacked agent can do is trade badly inside its limits.
///
///         Every agent swap passes these checks, in order:
///           1. owner has not frozen all agents            6. amountIn within that token's per-swap cap
///           2. agent holds an active session              7. today's volume for that token stays under its cap
///           3. session has not expired                    8. the venue has a pool for the pair
///           4. amount > 0 and tokenIn != tokenOut         9. `ref` was never used (a retry never trades twice)
///           5. agent may sell tokenIn and buy tokenOut   10. the owner's vault holds enough tokenIn
///         and after the trade: the output is at least the pool's price minus the session's max slippage.
///
///         Tripwire: selling or buying a token the owner never allowed, or going over the per-swap cap,
///         is what a tricked agent does. Such a swap doesn't revert: it's recorded on chain as a strike
///         (`SwapBlocked`) and nothing moves. After `maxStrikes` inside `window` (default 3 in 1 hour)
///         the contract revokes the agent by itself (`AgentLockedOut`).
///
///         Bigger moves go through the owner: `requestApproval`, then `approveRequest` or `rejectRequest`.
contract SwapGuard is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ types

    struct Session {
        uint64 expiresAt;
        uint16 maxSlippageBps; // max shortfall below the pool's price, in basis points
        uint32 epoch; // bumps on every grant and revoke; old limits and lists stop applying
        bool active;
    }

    /// @notice How much of one token an agent may sell. A token with no limit can't be sold.
    struct SellLimit {
        address token;
        uint128 maxPerSwap;
        uint128 maxPerDay;
    }

    struct Spend {
        uint64 dayStart;
        uint128 spent;
    }

    enum Reason {
        OK,
        Frozen,
        NoSession,
        Expired,
        ZeroAmount,
        SameToken,
        SellNotAllowed,
        BuyNotAllowed,
        OverPerSwapCap,
        OverDailyCap,
        NoPool,
        RefAlreadyUsed,
        InsufficientBalance
    }

    enum RequestStatus {
        None,
        Pending,
        Approved,
        Rejected
    }

    struct Request {
        address owner;
        address agent;
        address tokenIn;
        address tokenOut;
        uint128 amountIn;
        uint128 minOut;
        uint64 expiresAt;
        uint16 maxSlippageBps;
        RequestStatus status;
        bytes32 ref;
    }

    struct Tripwire {
        uint8 maxStrikes; // 0 = never lock out (strikes are still recorded)
        uint32 window;
        bool custom;
    }

    struct Strikes {
        uint64 windowStart;
        uint32 count;
    }

    // ------------------------------------------------------------------ storage

    ISwapVenue public immutable venue;

    uint16 public constant MAX_SLIPPAGE_BPS = 5_000;
    uint32 public constant DAY = 1 days;
    uint32 public constant MAX_REQUEST_TTL = 7 days;
    uint8 public constant DEFAULT_MAX_STRIKES = 3;
    uint32 public constant DEFAULT_STRIKE_WINDOW = 1 hours;

    mapping(address owner => mapping(address token => uint256)) public balanceOf;
    mapping(address owner => bool) public frozen;
    mapping(address owner => mapping(bytes32 ref => bool)) public refUsed;
    mapping(address owner => mapping(bytes32 ref => bool)) public refBlocked; // a blocked ref strikes once
    mapping(address owner => mapping(bytes32 ref => bool)) public refRequested;
    mapping(address owner => mapping(address agent => Session)) private _sessions;
    mapping(bytes32 key => SellLimit) private _sell; // key = keccak(owner, agent, epoch, token)
    mapping(bytes32 key => bool) private _buy;
    mapping(bytes32 key => Spend) private _spend;
    mapping(address owner => Tripwire) private _tripwire;
    mapping(address owner => mapping(address agent => Strikes)) private _strikes;
    mapping(uint256 id => Request) private _requests;
    uint256 public requestCount;

    // ------------------------------------------------------------------ events

    event Deposited(address indexed owner, address indexed token, uint256 amount);
    event Withdrawn(address indexed owner, address indexed token, address to, uint256 amount);
    event SessionGranted(
        address indexed owner, address indexed agent, uint32 epoch, uint64 expiresAt, uint16 maxSlippageBps
    );
    event SellLimitSet(
        address indexed owner, address indexed agent, address indexed token, uint128 maxPerSwap, uint128 maxPerDay
    );
    event BuyTokenSet(address indexed owner, address indexed agent, address indexed token, bool allowed);
    event SessionRevoked(address indexed owner, address indexed agent, uint32 epoch);
    event FrozenSet(address indexed owner, bool frozen);
    event Swapped(
        address indexed owner,
        address indexed agent,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        bytes32 ref
    );
    /// @notice A swap the agent asked for was refused and recorded as a strike. Nothing moved.
    event SwapBlocked(
        address indexed owner,
        address indexed agent,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        bytes32 ref,
        Reason reason,
        uint32 strikes
    );
    event AgentLockedOut(address indexed owner, address indexed agent, uint32 strikes, uint32 epoch);
    event TripwireSet(address indexed owner, uint8 maxStrikes, uint32 window);
    event ApprovalRequested(
        uint256 indexed id,
        address indexed owner,
        address indexed agent,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        bytes32 ref
    );
    event RequestSettled(uint256 indexed id, address indexed owner, bool approved);

    // ------------------------------------------------------------------ errors

    error SwapRejected(Reason reason);
    error ZeroAddress();
    error ZeroAmount();
    error InvalidPolicy();
    error InvalidTripwire();
    error InsufficientBalance(uint256 available, uint256 needed);
    error SlippageTooHigh(uint256 received, uint256 floor);
    error UnknownRequest(uint256 id);
    error NotRequestOwner(uint256 id);
    error RequestNotPending(uint256 id);
    error RequestExpired(uint256 id);
    error RefAlreadyUsed(bytes32 ref);
    error RefAlreadyRequested(bytes32 ref);

    constructor(ISwapVenue venue_) {
        if (address(venue_) == address(0)) revert ZeroAddress();
        venue = venue_;
    }

    // ================================================================== owner: funds

    function deposit(address token, uint256 amount) external nonReentrant {
        if (token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 got = IERC20(token).balanceOf(address(this)) - before; // credit what actually arrived
        balanceOf[msg.sender][token] += got;
        emit Deposited(msg.sender, token, got);
    }

    /// @notice Take tokens out at any time. Agents can never call this for you.
    function withdraw(address token, uint256 amount, address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 bal = balanceOf[msg.sender][token];
        if (bal < amount) revert InsufficientBalance(bal, amount);
        balanceOf[msg.sender][token] = bal - amount;
        emit Withdrawn(msg.sender, token, to, amount);
        IERC20(token).safeTransfer(to, amount);
    }

    // ================================================================== owner: controls

    /// @notice Give `agent` a fresh session. Replaces any earlier one, with its limits and lists.
    /// @param sells Tokens the agent may sell, each with a per-swap and a per-day cap.
    /// @param buys  Tokens the agent may buy. Anything else is refused and counts as a strike.
    function grantSession(
        address agent,
        uint64 expiresAt,
        uint16 maxSlippageBps,
        SellLimit[] calldata sells,
        address[] calldata buys
    ) external {
        if (agent == address(0)) revert ZeroAddress();
        if (expiresAt <= block.timestamp || maxSlippageBps > MAX_SLIPPAGE_BPS) revert InvalidPolicy();

        Session storage s = _sessions[msg.sender][agent];
        uint32 epoch = s.epoch + 1;
        s.epoch = epoch;
        s.expiresAt = expiresAt;
        s.maxSlippageBps = maxSlippageBps;
        s.active = true;
        delete _strikes[msg.sender][agent];
        emit SessionGranted(msg.sender, agent, epoch, expiresAt, maxSlippageBps);

        for (uint256 i; i < sells.length; ++i) {
            _setSell(msg.sender, agent, epoch, sells[i]);
        }
        for (uint256 i; i < buys.length; ++i) {
            _setBuy(msg.sender, agent, epoch, buys[i], true);
        }
    }

    function setSellLimits(address agent, SellLimit[] calldata sells) external {
        Session storage s = _liveSession(msg.sender, agent);
        for (uint256 i; i < sells.length; ++i) {
            _setSell(msg.sender, agent, s.epoch, sells[i]);
        }
    }

    function setBuyTokens(address agent, address[] calldata tokens, bool allowed) external {
        Session storage s = _liveSession(msg.sender, agent);
        for (uint256 i; i < tokens.length; ++i) {
            _setBuy(msg.sender, agent, s.epoch, tokens[i], allowed);
        }
    }

    function revokeSession(address agent) external {
        Session storage s = _sessions[msg.sender][agent];
        s.active = false;
        s.epoch += 1;
        emit SessionRevoked(msg.sender, agent, s.epoch);
    }

    /// @notice Kill switch: no agent can trade your vault until you unfreeze. Withdrawals still work.
    function setFrozen(bool frozen_) external {
        frozen[msg.sender] = frozen_;
        emit FrozenSet(msg.sender, frozen_);
    }

    function setTripwire(uint8 maxStrikes, uint32 window) external {
        if (maxStrikes != 0 && window == 0) revert InvalidTripwire();
        _tripwire[msg.sender] = Tripwire({maxStrikes: maxStrikes, window: window, custom: true});
        emit TripwireSet(msg.sender, maxStrikes, window);
    }

    // ================================================================== agent: trade

    /// @notice Trade `amountIn` of `tokenIn` from `owner`'s vault into `tokenOut`. The caller is the agent.
    ///         The output is credited to `owner`'s vault, never to the agent.
    /// @param minOut The agent's own floor. The contract also enforces the session's slippage limit.
    /// @param ref    A unique id for this trade. A retry with the same ref never trades twice.
    /// @return swapped False when the trade broke the allowlists or the per-swap cap: it was recorded
    ///         as a strike (`SwapBlocked`) and nothing moved. Other refusals revert.
    function swap(address owner, address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, bytes32 ref)
        external
        nonReentrant
        returns (bool swapped, uint256 amountOut)
    {
        address agent = msg.sender;
        Reason reason = check(owner, agent, tokenIn, tokenOut, amountIn, ref);
        if (reason == Reason.SellNotAllowed || reason == Reason.BuyNotAllowed || reason == Reason.OverPerSwapCap) {
            if (refBlocked[owner][ref]) revert SwapRejected(reason);
            _strike(owner, agent, tokenIn, tokenOut, amountIn, ref, reason);
            return (false, 0);
        }
        if (reason != Reason.OK) revert SwapRejected(reason);

        uint16 bps = _recordSpend(owner, agent, tokenIn, amountIn);
        refUsed[owner][ref] = true;

        amountOut = _trade(owner, tokenIn, tokenOut, amountIn, minOut, bps);
        emit Swapped(owner, agent, tokenIn, tokenOut, amountIn, amountOut, ref);
        return (true, amountOut);
    }

    // ================================================================== agent: escalate

    /// @notice Ask the owner to approve a trade the session doesn't allow on its own (a big move,
    ///         a new token). Needs an active session, so random addresses can't spam the owner.
    function requestApproval(
        address owner,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 minOut,
        bytes32 ref,
        uint32 ttl
    ) external returns (uint256 id) {
        if (tokenIn == address(0) || tokenOut == address(0)) revert ZeroAddress();
        if (amountIn == 0 || amountIn > type(uint128).max || minOut > type(uint128).max) revert ZeroAmount();
        if (frozen[owner]) revert SwapRejected(Reason.Frozen);
        Session storage s = _sessions[owner][msg.sender];
        if (!s.active) revert SwapRejected(Reason.NoSession);
        if (block.timestamp >= s.expiresAt) revert SwapRejected(Reason.Expired);
        if (refUsed[owner][ref]) revert RefAlreadyUsed(ref);
        if (refRequested[owner][ref]) revert RefAlreadyRequested(ref);
        refRequested[owner][ref] = true;
        if (ttl == 0 || ttl > MAX_REQUEST_TTL) ttl = MAX_REQUEST_TTL;

        id = ++requestCount;
        _requests[id] = Request({
            owner: owner,
            agent: msg.sender,
            tokenIn: tokenIn,
            tokenOut: tokenOut,
            amountIn: uint128(amountIn),
            minOut: uint128(minOut),
            expiresAt: uint64(block.timestamp + ttl),
            maxSlippageBps: s.maxSlippageBps,
            status: RequestStatus.Pending,
            ref: ref
        });
        emit ApprovalRequested(id, owner, msg.sender, tokenIn, tokenOut, amountIn, ref);
    }

    /// @notice The owner runs a pending request. Skips the agent's caps and lists (a human signed off),
    ///         but still needs the balance, an unused ref, a pool, and the slippage limit.
    function approveRequest(uint256 id) external nonReentrant returns (uint256 amountOut) {
        Request storage q = _ownRequest(id);
        if (q.expiresAt <= block.timestamp) revert RequestExpired(id);
        if (refUsed[q.owner][q.ref]) revert RefAlreadyUsed(q.ref);
        if (!venue.hasPool(q.tokenIn, q.tokenOut)) revert SwapRejected(Reason.NoPool);
        q.status = RequestStatus.Approved;
        refUsed[q.owner][q.ref] = true;
        emit RequestSettled(id, q.owner, true);

        amountOut = _trade(q.owner, q.tokenIn, q.tokenOut, q.amountIn, q.minOut, q.maxSlippageBps);
        emit Swapped(q.owner, q.agent, q.tokenIn, q.tokenOut, q.amountIn, amountOut, q.ref);
    }

    function rejectRequest(uint256 id) external {
        Request storage q = _ownRequest(id);
        q.status = RequestStatus.Rejected;
        emit RequestSettled(id, q.owner, false);
    }

    // ================================================================== views

    /// @notice Would this trade go through right now? Agents call it first (free) to get a plain reason.
    ///         The slippage limit is only known after the trade, so it isn't part of this answer.
    function check(address owner, address agent, address tokenIn, address tokenOut, uint256 amountIn, bytes32 ref)
        public
        view
        returns (Reason)
    {
        if (frozen[owner]) return Reason.Frozen;
        Session storage s = _sessions[owner][agent];
        if (!s.active) return Reason.NoSession;
        if (block.timestamp >= s.expiresAt) return Reason.Expired;
        if (amountIn == 0) return Reason.ZeroAmount;
        if (tokenIn == tokenOut) return Reason.SameToken;
        SellLimit memory l = _sell[_key(owner, agent, s.epoch, tokenIn)];
        if (l.maxPerSwap == 0) return Reason.SellNotAllowed;
        if (!_buy[_key(owner, agent, s.epoch, tokenOut)]) return Reason.BuyNotAllowed;
        if (amountIn > l.maxPerSwap) return Reason.OverPerSwapCap;
        if (_spentToday(owner, agent, s.epoch, tokenIn) + amountIn > l.maxPerDay) return Reason.OverDailyCap;
        if (!venue.hasPool(tokenIn, tokenOut)) return Reason.NoPool;
        if (refUsed[owner][ref]) return Reason.RefAlreadyUsed;
        if (balanceOf[owner][tokenIn] < amountIn) return Reason.InsufficientBalance;
        return Reason.OK;
    }

    function sessionOf(address owner, address agent) external view returns (Session memory) {
        return _sessions[owner][agent];
    }

    function sellLimitOf(address owner, address agent, address token) external view returns (SellLimit memory) {
        return _sell[_key(owner, agent, _sessions[owner][agent].epoch, token)];
    }

    function canBuy(address owner, address agent, address token) external view returns (bool) {
        Session storage s = _sessions[owner][agent];
        return s.active && _buy[_key(owner, agent, s.epoch, token)];
    }

    /// @notice How much of `token` the agent can still sell today (also limited by the vault balance).
    function remainingToday(address owner, address agent, address token) external view returns (uint256) {
        Session storage s = _sessions[owner][agent];
        if (frozen[owner] || !s.active || block.timestamp >= s.expiresAt) return 0;
        uint256 cap = _sell[_key(owner, agent, s.epoch, token)].maxPerDay;
        uint256 spent = _spentToday(owner, agent, s.epoch, token);
        uint256 left = cap > spent ? cap - spent : 0;
        uint256 bal = balanceOf[owner][token];
        return left < bal ? left : bal;
    }

    /// @notice The lowest output the contract accepts for this trade right now, from the pool's price.
    function minOutFor(address owner, address agent, address tokenIn, address tokenOut, uint256 amountIn)
        external
        view
        returns (uint256)
    {
        return _floor(tokenIn, tokenOut, amountIn, _sessions[owner][agent].maxSlippageBps);
    }

    function tripwireOf(address owner) public view returns (uint8 maxStrikes, uint32 window) {
        Tripwire memory t = _tripwire[owner];
        return t.custom ? (t.maxStrikes, t.window) : (DEFAULT_MAX_STRIKES, DEFAULT_STRIKE_WINDOW);
    }

    function strikesOf(address owner, address agent) external view returns (uint32) {
        Strikes memory k = _strikes[owner][agent];
        (, uint32 window) = tripwireOf(owner);
        return block.timestamp >= uint256(k.windowStart) + window ? 0 : k.count;
    }

    function requestOf(uint256 id) external view returns (Request memory) {
        return _requests[id];
    }

    // ================================================================== internals

    /// @dev Sends tokenIn to the venue, trades, and credits whatever comes back (output and any unused
    ///      input) to the owner. Measured by balance, so a venue can't over-report.
    function _trade(address owner, address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, uint16 bps)
        private
        returns (uint256 amountOut)
    {
        uint256 bal = balanceOf[owner][tokenIn];
        if (bal < amountIn) revert InsufficientBalance(bal, amountIn);
        uint256 floor = _floor(tokenIn, tokenOut, amountIn, bps);
        if (minOut > floor) floor = minOut;

        balanceOf[owner][tokenIn] = bal - amountIn;
        uint256 inBefore = IERC20(tokenIn).balanceOf(address(this));
        uint256 outBefore = IERC20(tokenOut).balanceOf(address(this));
        IERC20(tokenIn).safeTransfer(address(venue), amountIn);
        venue.swapExactIn(tokenIn, tokenOut, amountIn, floor, address(this));
        uint256 refund = IERC20(tokenIn).balanceOf(address(this)) + amountIn - inBefore;
        amountOut = IERC20(tokenOut).balanceOf(address(this)) - outBefore;
        if (amountOut < floor) revert SlippageTooHigh(amountOut, floor);

        balanceOf[owner][tokenIn] += refund;
        balanceOf[owner][tokenOut] += amountOut;
    }

    function _recordSpend(address owner, address agent, address tokenIn, uint256 amountIn)
        private
        returns (uint16 maxSlippageBps)
    {
        Session storage s = _sessions[owner][agent];
        Spend storage sp = _spend[_key(owner, agent, s.epoch, tokenIn)];
        if (block.timestamp >= uint256(sp.dayStart) + DAY) {
            sp.dayStart = uint64(block.timestamp);
            sp.spent = 0;
        }
        sp.spent += uint128(amountIn); // safe: amountIn <= maxPerSwap (uint128)
        return s.maxSlippageBps;
    }

    function _floor(address tokenIn, address tokenOut, uint256 amountIn, uint16 bps) private view returns (uint256) {
        uint256 spot = venue.quoteSpot(tokenIn, tokenOut, amountIn);
        return spot * (10_000 - bps) / 10_000;
    }

    function _strike(
        address owner,
        address agent,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        bytes32 ref,
        Reason reason
    ) private {
        refBlocked[owner][ref] = true;
        (uint8 maxStrikes, uint32 window) = tripwireOf(owner);
        Strikes storage k = _strikes[owner][agent];
        if (block.timestamp >= uint256(k.windowStart) + window) {
            k.windowStart = uint64(block.timestamp);
            k.count = 0;
        }
        uint32 count = k.count + 1;
        k.count = count;
        emit SwapBlocked(owner, agent, tokenIn, tokenOut, amountIn, ref, reason, count);

        if (maxStrikes != 0 && count >= maxStrikes) {
            Session storage s = _sessions[owner][agent];
            s.active = false;
            s.epoch += 1;
            delete _strikes[owner][agent];
            emit SessionRevoked(owner, agent, s.epoch);
            emit AgentLockedOut(owner, agent, count, s.epoch);
        }
    }

    function _liveSession(address owner, address agent) private view returns (Session storage s) {
        s = _sessions[owner][agent];
        if (!s.active) revert SwapRejected(Reason.NoSession);
    }

    function _setSell(address owner, address agent, uint32 epoch, SellLimit calldata l) private {
        if (l.token == address(0)) revert ZeroAddress();
        if (l.maxPerDay < l.maxPerSwap) revert InvalidPolicy();
        _sell[_key(owner, agent, epoch, l.token)] = l;
        emit SellLimitSet(owner, agent, l.token, l.maxPerSwap, l.maxPerDay);
    }

    function _setBuy(address owner, address agent, uint32 epoch, address token, bool allowed) private {
        if (token == address(0)) revert ZeroAddress();
        _buy[_key(owner, agent, epoch, token)] = allowed;
        emit BuyTokenSet(owner, agent, token, allowed);
    }

    function _ownRequest(uint256 id) private view returns (Request storage q) {
        q = _requests[id];
        if (q.status == RequestStatus.None) revert UnknownRequest(id);
        if (q.owner != msg.sender) revert NotRequestOwner(id);
        if (q.status != RequestStatus.Pending) revert RequestNotPending(id);
    }

    function _spentToday(address owner, address agent, uint32 epoch, address token) private view returns (uint256) {
        Spend memory sp = _spend[_key(owner, agent, epoch, token)];
        return block.timestamp >= uint256(sp.dayStart) + DAY ? 0 : sp.spent;
    }

    function _key(address owner, address agent, uint32 epoch, address token) private pure returns (bytes32) {
        return keccak256(abi.encode(owner, agent, epoch, token));
    }
}
