// Reads one confidential transfer straight from Stellar. Used by the auditor page,
// so nothing served by the foundation's console has to be trusted.

import { toHex } from './encoding.ts';

export interface ChainTransfer {
  successful: boolean;
  contract: string;
  from: string;
  to: string;
  /** `c_transfer`: the commitment the contract added to the recipient's balance. */
  commitment: string;
}

/** Decode a `confidential_transfer` call and confirm the envelope hashes to `txHash`. */
export async function decodeTransfer(envelopeXdr: string, passphrase: string, txHash: string, successful: boolean): Promise<ChainTransfer> {
  const { Address, TransactionBuilder, scValToNative, xdr } = await import('@stellar/stellar-sdk');
  const parsed = TransactionBuilder.fromXDR(envelopeXdr, passphrase);
  if (toHex(parsed.hash()) !== txHash) throw new Error('transaction data does not match its hash');
  const tx = 'innerTransaction' in parsed ? parsed.innerTransaction : parsed;
  const op = tx.operations[0];
  if (tx.operations.length !== 1 || op.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract')
    throw new Error('not a contract call');
  const call = op.func.invokeContract;
  if (String(call.functionName) !== 'confidential_transfer') throw new Error('not a confidential transfer');
  const [from, to, data] = call.args.map((a) => scValToNative(a)) as [string, string, Uint8Array];
  const { payload } = scValToNative(xdr.ScVal.fromXDR(data)) as { payload: { c_transfer: Uint8Array } };
  return { successful, contract: Address.fromScAddress(call.contractAddress).toString(), from, to, commitment: toHex(payload.c_transfer) };
}

export async function fetchTestnetTransfer(txHash: string): Promise<ChainTransfer | null> {
  if (!/^[0-9a-f]{64}$/.test(txHash)) return null;
  const j = await readTransaction(txHash);
  return j && decodeTransfer(j.envelope_xdr, 'Test SDF Network ; September 2015', txHash, j.successful);
}

/** Read-only, so dropped or slow connections are simply tried again. */
async function readTransaction(txHash: string): Promise<{ envelope_xdr: string; successful: boolean } | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(`https://horizon-testnet.stellar.org/transactions/${txHash}`, { signal: AbortSignal.timeout(20_000) });
      if (r.status === 404) return null;
      if (r.ok) return (await r.json()) as { envelope_xdr: string; successful: boolean };
    } catch {
      /* network trouble: retry below */
    }
    if (attempt === 4) throw new Error('Could not reach Stellar testnet. Check your connection and try again.');
    await new Promise((done) => setTimeout(done, attempt * 700));
  }
}
