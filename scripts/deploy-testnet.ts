// Deploys our own confidential XLM token on Stellar testnet, bound to an auditor key
// that only this foundation holds. It reuses the contract code OpenZeppelin's demo
// already uploaded, and its shared proof verifier (which holds no secrets).
//
//   pnpm deploy:testnet

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Address, Asset, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { fromHex, randomBytes, toHex } from '../shared/encoding.ts';
import { H, mul, pointHex, randomScalar } from '../shared/pedersen.ts';
import { deploymentFile, type Deployment } from '../server/engine/testnet.ts';

const VERIFIER = 'CAN45PFA5CVUCU3JB77IE2JNWNTRCDWMRNG55U452L3N2IOCAGOLTUVQ';
const TOKEN_WASM = '0975f6507ee9d96c2bfaed95d2660ffe9f040820de8812d4d87f4c3e80982437';
const AUDITOR_WASM = 'b8b247677b7d8148a4f82fabebf787eb0a43f995373adb6cc6e9d3564952c137';
const AUDITOR_ID = 0;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.LL_DATA_DIR ?? join(root, 'data');
const file = deploymentFile(dataDir);
if (existsSync(file)) {
  console.log(`Already deployed: ${file}`);
  process.exit(0);
}
mkdirSync(dataDir, { recursive: true });

const server = new rpc.Server(process.env.LL_RPC_URL ?? 'https://soroban-testnet.stellar.org');
const kp = Keypair.random();
const funded = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
if (!funded.ok) throw new Error(`Testnet faucet failed: ${funded.status}`);

async function submit(op: ReturnType<typeof Operation.createCustomContract>) {
  const tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const ready = await server.prepareTransaction(tx);
  ready.sign(kp);
  const sent = await server.sendTransaction(ready);
  if (sent.status === 'ERROR') throw new Error(`Rejected: ${JSON.stringify(sent.errorResult)}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== 'SUCCESS') throw new Error(`Transaction ${sent.hash} ended as ${done.status}`);
  return { hash: sent.hash, value: done.returnValue ? scValToNative(done.returnValue) : undefined };
}

const me = new Address(kp.publicKey());
const deploy = async (wasmHash: string, constructorArgs: xdr.ScVal[]) =>
  submit(Operation.createCustomContract({ address: me, wasmHash: fromHex(wasmHash) as never, salt: randomBytes(32) as never, constructorArgs }));

const auditor = await deploy(AUDITOR_WASM, [me.toScVal(), me.toScVal()]);
console.log(`auditor registry ${auditor.value}  tx ${auditor.hash}`);

// K = k·H. Whoever holds k can open every amount on this token.
const secret = randomScalar();
const key = pointHex(mul(H, secret));
const registered = await submit(
  Operation.invokeContractFunction({
    contract: auditor.value,
    function: 'register_key',
    args: [xdr.ScVal.scvU32(AUDITOR_ID), xdr.ScVal.scvBytes(fromHex(key) as never), me.toScVal()],
  }),
);
console.log(`auditor key registered  tx ${registered.hash}`);

const underlying = Asset.native().contractId(Networks.TESTNET);
const token = await deploy(TOKEN_WASM, [underlying, VERIFIER, auditor.value].map((c) => new Address(c).toScVal()));
console.log(`token ${token.value}  tx ${token.hash}`);

const out: Deployment = {
  token: token.value,
  verifier: VERIFIER,
  auditor: auditor.value,
  auditorId: AUDITOR_ID,
  auditorSecret: toHex(fromHex(secret.toString(16).padStart(64, '0'))),
  deployer: { address: kp.publicKey(), secret: kp.secret() },
};
writeFileSync(file, JSON.stringify(out, null, 2), { mode: 0o600 });
console.log(`Saved to ${file} (contains secrets, ignored by git)`);
