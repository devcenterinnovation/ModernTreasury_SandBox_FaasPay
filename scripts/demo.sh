#!/usr/bin/env bash
# FaaSPay x Modern Treasury demo: KYC -> account -> fund -> transfer -> enquiry.
# Sandbox only. Needs the service running (npm run dev) and the MT webhook tunnel up.
set -euo pipefail

BASE="${BASE:-http://localhost:3000}"
KEY="${KEY:-$(grep '^INTERNAL_API_KEYS=' .env | cut -d= -f2- | cut -d, -f1)}"
RUN="$(date +%s)"

api() { curl -sS --fail-with-body "$BASE$1" -H "x-api-key: $KEY" -H 'content-type: application/json' "${@:2}"; }
field() { python3 -c 'import sys,json; print(json.load(sys.stdin)[sys.argv[1]])' "$1"; }
step() { printf '\n== %s\n' "$1"; }

# wait_for PATH FIELD WANTED: poll until the field has the wanted value (60 s max)
wait_for() {
  for _ in $(seq 1 30); do
    [ "$(api "$1" | field "$2")" = "$3" ] && return 0
    sleep 2
  done
  echo "timed out: $2 never became $3 on $1" >&2
  exit 1
}

customer() { # $1=externalRef $2=first name $3=phone suffix
  local ssn
  ssn="$(python3 -c "import random; print('%03d%02d%04d' % (random.randint(100,665), random.randint(1,99), random.randint(1,9999)))")"
  api /v1/customers -d @- <<JSON | field id
{"externalRef":"$1","firstName":"$2","lastName":"Demo","dateOfBirth":"1991-04-12","email":"$1@example.com","phone":"+1212555$3","employmentStatus":"employed","address":{"line1":"1 Test St","city":"New York","region":"NY","postalCode":"10001","country":"US"},"identification":{"type":"us_ssn","number":"$ssn","issuingCountry":"US"},"termsOfUse":{"acceptedAt":"$(date -u +%Y-%m-%dT%H:%M:%SZ)","ipAddress":"203.0.113.10"}}
JSON
}
account() { api "/v1/customers/$1/accounts" -d '{"currency":"USD"}' | field id; }
balance() { api "/v1/accounts/$1/balance"; echo; }

step "1. Create legal entities (KYC)"
CA="$(customer "demo_a_$RUN" Alice 0101)"
CB="$(customer "demo_b_$RUN" Bola 0102)"
echo "customers: $CA $CB"
wait_for "/v1/customers/$CA" kycStatus active
wait_for "/v1/customers/$CB" kycStatus active
echo "both customers active"

step "2. Open USD accounts"
AA="$(account "$CA")"
AB="$(account "$CB")"
wait_for "/v1/accounts/$AA" status active
wait_for "/v1/accounts/$AB" status active
api "/v1/accounts/$AA"; echo

step "3. Fund account A (starts at zero)"
balance "$AA"
api "/v1/accounts/$AA/sandbox-fund" -d '{"amount":50000}'; echo
wait_for "/v1/accounts/$AA/balance" availableMinor 50000
balance "$AA"

step "4. Transfer 100.00 USD from A to B"
api /v1/transfers -H "Idempotency-Key: $(uuidgen)" -d "{\"fromAccountId\":\"$AA\",\"toAccountId\":\"$AB\",\"amount\":10000}"; echo
wait_for "/v1/accounts/$AB/balance" availableMinor 10000

step "5. Account enquiry"
balance "$AA"
balance "$AB"
api "/v1/accounts/$AB/bank-details"; echo
