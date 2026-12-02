#!/usr/bin/env bash
# The whole story on Hedera testnet: the owner wraps HBAR, funds the vault and grants the agent a budget;
# the agent buys SAUCE on SaucerSwap, then a "poisoned" agent tries three bad trades and gets locked out.
#
#   ./script/livetest-hedera.sh
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

R=${HEDERA_RPC_URL:-https://testnet.hashio.io/api}
G=$HEDERA_SWAPGUARD
OWNER=$DEMO_OWNER_ADDRESS
AGENT=$DEMO_AGENT_ADDRESS
WHBAR_CONTRACT=0x0000000000000000000000000000000000003aD1 # 0.0.15057, wraps HBAR into the WHBAR token
RUN=$(date +%s)

send() { local key=$1; shift; cast send --rpc-url "$R" --private-key "$key" "$@" --json | jq -r '.status + " https://hashscan.io/testnet/transaction/" + .transactionHash'; }
ref() { cast keccak "$RUN-$1"; }

echo "owner: wrap 20 HBAR      $(send "$DEMO_OWNER_KEY" $WHBAR_CONTRACT 'deposit()' --value 20ether)"
echo "owner: approve           $(send "$DEMO_OWNER_KEY" "$HEDERA_WHBAR" 'approve(address,uint256)' "$G" 2000000000)"
echo "owner: deposit 20 WHBAR  $(send "$DEMO_OWNER_KEY" "$G" 'deposit(address,uint256)' "$HEDERA_WHBAR" 2000000000)"
# The agent may sell up to 2 WHBAR per trade and 6 a day, buy only SAUCE, with at most 1% slippage.
echo "owner: grant session     $(send "$DEMO_OWNER_KEY" "$G" 'grantSession(address,uint64,uint16,(address,uint128,uint128)[],address[])' \
  "$AGENT" $(( $(date +%s) + 7*86400 )) 100 "[($HEDERA_WHBAR,200000000,600000000)]" "[$HEDERA_SAUCE]")"
if [ "$(cast balance "$AGENT" --rpc-url "$R")" = "0" ]; then
  echo "owner: gas for the agent $(send "$DEMO_OWNER_KEY" "$AGENT" --value 10ether)"
fi

swap() { send "$DEMO_AGENT_KEY" "$G" 'swap(address,address,address,uint256,uint256,bytes32)' "$OWNER" "$1" "$2" "$3" 0 "$(ref "$4")"; }
echo "agent: 1 WHBAR -> SAUCE   $(swap "$HEDERA_WHBAR" "$HEDERA_SAUCE" 100000000 buy)"
echo "agent: 5 WHBAR -> SCAM    $(swap "$HEDERA_WHBAR" "$HEDERA_SCAM" 500000000 attack-1)"
echo "agent: 10 WHBAR -> SAUCE  $(swap "$HEDERA_WHBAR" "$HEDERA_SAUCE" 1000000000 attack-2)"
echo "agent: 1 WHBAR -> SCAM    $(swap "$HEDERA_WHBAR" "$HEDERA_SCAM" 100000000 attack-3)"

echo "session (expiry, slippage, epoch, active): $(cast call "$G" 'sessionOf(address,address)((uint64,uint16,uint32,bool))' "$OWNER" "$AGENT" --rpc-url "$R")"
echo "vault WHBAR: $(cast call "$G" 'balanceOf(address,address)(uint256)' "$OWNER" "$HEDERA_WHBAR" --rpc-url "$R")"
echo "vault SAUCE: $(cast call "$G" 'balanceOf(address,address)(uint256)' "$OWNER" "$HEDERA_SAUCE" --rpc-url "$R")"
echo "agent SAUCE: $(cast call "$HEDERA_SAUCE" 'balanceOf(address)(uint256)' "$AGENT" --rpc-url "$R")"
