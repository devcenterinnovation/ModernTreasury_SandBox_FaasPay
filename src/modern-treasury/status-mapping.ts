import type { InternalAccount } from 'modern-treasury/resources/internal-accounts/internal-accounts';
import type { LegalEntity } from 'modern-treasury/resources/legal-entities';
import type { Account, Customer } from '../database/schema';

export function mapLegalEntityStatus(status: LegalEntity['status']): Customer['kycStatus'] {
  switch (status) {
    case 'active':
    case 'denied':
    case 'suspended':
      return status;
    case 'pending':
    case 'draft':
    case null:
      return 'pending';
  }
}

export function mapInternalAccountStatus(status: InternalAccount['status']): Account['status'] {
  return status ?? 'pending_activation';
}

/** Fields we persist from an MT internal account. Only masked/non-secret values. */
export function internalAccountFields(ia: InternalAccount) {
  const safe = ia.account_details[0]?.account_number_safe;
  return {
    mtInternalAccountId: ia.id,
    status: mapInternalAccountStatus(ia.status),
    accountNumberLast4: safe ? safe.slice(-4) : null,
    routingNumber: ia.routing_details[0]?.routing_number ?? null,
  };
}

/** MT 400/422 means nothing was created upstream and the caller must fix input. */
export function isClientError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err.status === 400 || err.status === 422)
  );
}
