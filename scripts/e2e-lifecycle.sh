#!/usr/bin/env bash
# End-to-end lifecycle check against the live Aevum deployment.
#
#   pnpm e2e:lifecycle
#
# Walks the whole hold state machine with real transactions and asserts after
# every step, reading the chain for each assertion rather than trusting a value
# this script set earlier. 22 checks.
#
# Requires three funded testnet keys in .env — PRIVATE_KEY (the payer),
# MERCHANT_PRIVATE_KEY and SWEEPER_PRIVATE_KEY — because `authorize` rejects
# merchant == payer, and the permissionless reclaim only proves anything when it
# comes from an address with no relationship to the hold. A reviewer without
# keys should run `pnpm demo:mandate --dry-run` and `pnpm agent:dry-run`
# instead; both work with no .env at all.
#
# Amounts are deliberately tiny. The faucet gives roughly 5 tUSD8 per 24 hours
# and there is no refill, so the run is sized to prove the behaviour rather than
# to look impressive in a screenshot. Net cost per run is whatever the merchant
# captures: 0.15 tUSD8, moving payer -> merchant. Everything else is escrowed
# and returned.
#
# Safe to re-run. Each run opens three fresh holds and settles all three, so the
# vault returns to the balance it started with.
# Every assertion reads the chain, never a local variable we set earlier.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

if [ ! -f .env ]; then
  echo "No .env found. This check sends real transactions and needs three funded" >&2
  echo "testnet keys. Copy .env.example and fill PRIVATE_KEY," >&2
  echo "MERCHANT_PRIVATE_KEY and SWEEPER_PRIVATE_KEY." >&2
  echo >&2
  echo "Nothing to configure? Run these instead — both work with no .env:" >&2
  echo "  pnpm agent:dry-run" >&2
  echo "  pnpm demo:mandate --dry-run" >&2
  exit 1
fi
set -a; . ./.env; set +a

for v in AEVUM_RPC_URL PREAUTH_VAULT_ADDRESS TUSD8_ADDRESS DEPLOYER_ADDRESS \
         PRIVATE_KEY MERCHANT_ADDRESS MERCHANT_PRIVATE_KEY SWEEPER_ADDRESS \
         SWEEPER_PRIVATE_KEY; do
  if [ -z "${!v:-}" ]; then
    echo "$v is empty in .env. See the header of this file for why each key is needed." >&2
    exit 1
  fi
done

for cmd in cast node; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "$cmd is not on PATH." >&2; exit 1; }
done

RPC="$AEVUM_RPC_URL"; V="$PREAUTH_VAULT_ADDRESS"; T="$TUSD8_ADDRESS"
PAYER="$DEPLOYER_ADDRESS";    PAYER_PK="$PRIVATE_KEY"
MERCH="$MERCHANT_ADDRESS";    MERCH_PK="$MERCHANT_PRIVATE_KEY"
SWEEP="$SWEEPER_ADDRESS";     SWEEP_PK="$SWEEPER_PRIVATE_KEY"

pass=0; fail=0
ok()   { pass=$((pass+1)); printf '    PASS  %s\n' "$1"; }
bad()  { fail=$((fail+1)); printf '    FAIL  %s\n' "$1"; }
check(){ [ "$2" = "$3" ] && ok "$1 ($2)" || bad "$1: expected $3, got $2"; }

num()  { cast call "$@" --rpc-url "$RPC" 2>/dev/null | tail -1 | awk '{print $1}'; }
bal()  { num "$T" "balanceOf(address)(uint256)" "$1"; }
state(){ cast call "$V" "getHold(uint256)((address,uint64,uint8,address,uint128,uint128))" "$1" --rpc-url "$RPC" 2>/dev/null \
         | tail -1 | tr -d '()' | awk -F', ' '{print $3}'; }
held() { cast call "$V" "getHold(uint256)((address,uint64,uint8,address,uint128,uint128))" "$1" --rpc-url "$RPC" 2>/dev/null \
         | tail -1 | tr -d '()' | awk -F', ' '{print $5}' | awk '{print $1}'; }
cap()  { cast call "$V" "getHold(uint256)((address,uint64,uint8,address,uint128,uint128))" "$1" --rpc-url "$RPC" 2>/dev/null \
         | tail -1 | tr -d '()' | awk -F', ' '{print $6}' | awk '{print $1}'; }
send() { cast send "$@" --rpc-url "$RPC" --json 2>/dev/null \
         | tail -1 | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);process.stdout.write(j.status+" "+j.transactionHash)}catch(e){process.stdout.write("ERR -")}})'; }
solvent(){ cast call "$V" "solvency()(uint256,uint256,bool)" --rpc-url "$RPC" 2>/dev/null | tail -1; }
usd()  { node -e "process.stdout.write((Number(process.argv[1])/1e6).toFixed(2))" "$1"; }

echo "════════════════════════════════════════════════════════════"
echo "  Fiducia — live lifecycle end-to-end"
echo "════════════════════════════════════════════════════════════"
echo "  vault     $V"
echo "  chain     $(cast chain-id --rpc-url "$RPC" 2>/dev/null | tail -1)   head $(cast block-number --rpc-url "$RPC" 2>/dev/null | tail -1)"
echo "  payer     $PAYER   $(usd "$(bal "$PAYER")") tUSD8"
echo "  merchant  $MERCH   $(usd "$(bal "$MERCH")") tUSD8"
echo "  sweeper   $SWEEP   $(usd "$(bal "$SWEEP")") tUSD8  (unrelated to any hold)"
echo

P0=$(bal "$PAYER"); M0=$(bal "$MERCH"); S0=$(bal "$SWEEP"); V0=$(bal "$V")
echo "  escrowed  $(usd "$V0") tUSD8 already in the vault from earlier holds"
echo

# ── 0. approve ───────────────────────────────────────────────────────────────
echo "── 0. payer approves the vault for 0.50 tUSD8"
r=$(send "$T" "approve(address,uint256)" "$V" 500000 --private-key "$PAYER_PK")
echo "    tx ${r#* }"
check "approve succeeded" "${r%% *}" "0x1"
check "allowance is now 0.50" "$(num "$T" 'allowance(address,address)(uint256)' "$PAYER" "$V")" "500000"
echo

# ── 1. the hotel flow: authorize, partial capture, close ─────────────────────
echo "── 1. authorize 0.30, capture 0.10, then close taking 0.05 more"
EXP=$(( $(cast block --rpc-url "$RPC" --field timestamp 2>/dev/null | tail -1) + 3600 ))
A=$(num "$V" 'nextHoldId()(uint256)')
r=$(send "$V" "authorize(address,uint256,uint64)" "$MERCH" 300000 "$EXP" --private-key "$PAYER_PK")
echo "    authorize -> hold #$A   tx ${r#* }"
check "hold #$A is Active"                 "$(state "$A")" "1"
check "hold #$A holds 0.30"                "$(held "$A")"  "300000"
check "payer paid 0.30 into escrow"        "$(bal "$PAYER")" "$((P0-300000))"

r=$(send "$V" "capture(uint256,uint256)" "$A" 100000 --private-key "$MERCH_PK")
echo "    partial capture 0.10   tx ${r#* }"
check "hold #$A still Active after partial" "$(state "$A")" "1"
check "hold #$A captured 0.10"              "$(cap "$A")"   "100000"
check "merchant received 0.10"              "$(bal "$MERCH")" "$((M0+100000))"

r=$(send "$V" "captureAndClose(uint256,uint256)" "$A" 50000 --private-key "$MERCH_PK")
echo "    captureAndClose 0.05   tx ${r#* }"
check "hold #$A is now Captured"            "$(state "$A")" "2"
check "merchant has 0.15 total"             "$(bal "$MERCH")" "$((M0+150000))"
check "payer got the 0.15 remainder back"   "$(bal "$PAYER")" "$((P0-150000))"
echo "    solvency: $(solvent)"
echo

# ── 2. void returns everything ───────────────────────────────────────────────
echo "── 2. authorize 0.10, merchant voids it"
P2=$(bal "$PAYER")
B=$(num "$V" 'nextHoldId()(uint256)')
r=$(send "$V" "authorize(address,uint256,uint64)" "$MERCH" 100000 "$EXP" --private-key "$PAYER_PK")
echo "    authorize -> hold #$B   tx ${r#* }"
check "payer is down 0.10"  "$(bal "$PAYER")" "$((P2-100000))"
r=$(send "$V" "void(uint256)" "$B" --private-key "$MERCH_PK")
echo "    void                   tx ${r#* }"
check "hold #$B is Voided"              "$(state "$B")" "3"
check "payer is whole again"            "$(bal "$PAYER")" "$P2"
check "merchant gained nothing"         "$(bal "$MERCH")" "$((M0+150000))"
echo

# ── 3. expiry and the permissionless reclaim ─────────────────────────────────
echo "── 3. authorize 0.08 expiring in 60s, then a stranger reclaims it"
P3=$(bal "$PAYER")
NOW=$(cast block --rpc-url "$RPC" --field timestamp 2>/dev/null | tail -1)
C=$(num "$V" 'nextHoldId()(uint256)')
r=$(send "$V" "authorize(address,uint256,uint64)" "$MERCH" 80000 "$((NOW+60))" --private-key "$PAYER_PK")
echo "    authorize -> hold #$C expiring at $((NOW+60))   tx ${r#* }"

echo "    the merchant tries to reclaim before expiry (must revert)"
pre=$(cast send "$V" "reclaim(uint256)" "$C" --rpc-url "$RPC" --private-key "$MERCH_PK" 2>&1 | grep -ciE "HoldNotYetExpired|revert|error")
[ "$pre" -gt 0 ] && ok "reclaim before expiry was rejected" || bad "reclaim before expiry was NOT rejected"

printf "    waiting for expiry"
for i in $(seq 1 30); do
  t=$(cast block --rpc-url "$RPC" --field timestamp 2>/dev/null | tail -1)
  [ "$t" -gt "$((NOW+60))" ] && { echo " — chain time $t > $((NOW+60))"; break; }
  printf "."; sleep 5
done

r=$(send "$V" "reclaim(uint256)" "$C" --private-key "$SWEEP_PK")
echo "    reclaim by the sweeper  tx ${r#* }"
check "hold #$C is Reclaimed"                   "$(state "$C")" "4"
check "payer is whole again"                    "$(bal "$PAYER")" "$P3"
check "the sweeper was paid nothing"            "$(bal "$SWEEP")" "$S0"
check "merchant gained nothing from the lapse"  "$(bal "$MERCH")" "$((M0+150000))"
echo

# ── 4. closing invariants ────────────────────────────────────────────────────
echo "── 4. invariants"
S=$(cast call "$V" "stats()((uint64,uint64,uint64,uint64,uint128,uint128,uint128,uint128))" --rpc-url "$RPC" 2>/dev/null | tail -1)
echo "    stats $S"
echo "    $(solvent)"
B_=$(num "$T" 'balanceOf(address)(uint256)' "$V"); O_=$(num "$V" 'totalHeld()(uint256)')
check "vault balance equals what it owes" "$B_" "$O_"
# The vault's opening balance is inside the system, not outside it: holds from
# earlier runs are still escrowed. The first version of this check omitted V0,
# so it failed against a chain that was behaving correctly — which is the wrong
# way round, and worth leaving a comment about rather than quietly fixing.
TOT=$(( $(bal "$PAYER") + $(bal "$MERCH") + $(bal "$SWEEP") + B_ ))
TOT0=$(( P0 + M0 + S0 + V0 ))
check "value conserved across payer, merchant, sweeper and vault" "$TOT" "$TOT0"
echo "    payer $(usd "$(bal "$PAYER")")  merchant $(usd "$(bal "$MERCH")")  sweeper $(usd "$(bal "$SWEEP")")  vault $(usd "$B_")"
echo
echo "════════════════════════════════════════════════════════════"
echo "  $pass passed, $fail failed"
echo "════════════════════════════════════════════════════════════"
[ "$fail" -eq 0 ]
