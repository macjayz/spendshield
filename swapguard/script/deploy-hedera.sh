#!/usr/bin/env bash
# Deploys SwapGuard on Hedera testnet against SaucerSwap V1, with the demo owner key from .env.
# Hedera's native tokens (HTS) can't be simulated by forge locally, so this uses forge create / cast send,
# and the JSON-RPC relay estimates gas.
#
#   ./script/deploy-hedera.sh
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

R=${HEDERA_RPC_URL:-https://testnet.hashio.io/api}
K=$DEMO_OWNER_KEY
FACTORY=0x00000000000000000000000000000000000026E7  # SaucerSwapV1Factory 0.0.9959
ROUTER=0x0000000000000000000000000000000000004b40   # SaucerSwapV1RouterV3 0.0.19264
WHBAR=0x0000000000000000000000000000000000003aD2    # WHBAR token 0.0.15058
SAUCE=0x0000000000000000000000000000000000120f46    # SAUCE token 0.0.1183558

create() { forge create --broadcast --json --rpc-url "$R" --private-key "$K" "$@" | jq -r .deployedTo; }
send() { cast send --rpc-url "$R" --private-key "$K" "$@" --json | jq -r '.status + " " + .transactionHash'; }

venue=$(create src/venues/SaucerSwapV1Venue.sol:SaucerSwapV1Venue --constructor-args $FACTORY $ROUTER)
echo "SaucerSwapV1Venue $venue"
guard=$(create src/hedera/HederaSwapGuard.sol:HederaSwapGuard --constructor-args "$venue")
echo "HederaSwapGuard   $guard"
scam=$(create src/tokens/TestToken.sol:TestToken --constructor-args "Totally Safe Token" SCAM)
echo "SCAM              $scam"

echo "associate venue:  $(send "$venue" 'associate(address[])' "[$WHBAR,$SAUCE]")"
echo "associate guard:  $(send "$guard" 'associate(address[])' "[$WHBAR,$SAUCE]")"

{
  echo "HEDERA_VENUE=$venue"
  echo "HEDERA_SWAPGUARD=$guard"
  echo "HEDERA_SCAM=$scam"
  echo "HEDERA_WHBAR=$WHBAR"
  echo "HEDERA_SAUCE=$SAUCE"
} >> .env
echo "Saved to .env"
