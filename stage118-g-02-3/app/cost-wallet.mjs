// SPDX-License-Identifier: MIT
import { lstatSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Wallet, Transaction, getAddress } from '../../dex/node_modules/ethers/lib.esm/index.js';
import { openMonthlyAdmission } from '../../stage118-g-02-2/app/monthly-admission.mjs';

export async function openCostWallet({ path, profile, rpc, attestQuoteSources, encryptedWallet, password }) {
  const dbPath = realpathSync(path);
  for (const entry of [dbPath, dirname(dbPath)]) {
    const info = lstatSync(entry);
    if (info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
      throw new Error('Cost ledger requires private storage');
    }
  }
  const original = lstatSync(dbPath);
  if (!original.isFile()) throw new Error('Cost ledger is not a regular file');
  // Opening an existing SQLite file must not provision a new monthly ledger.
  const reader = new DatabaseSync(dbPath, { readOnly: true });
  let ledger;
  let closed = false;
  try {
    if (!reader.prepare('SELECT value FROM configuration WHERE id=1').get()) {
      throw new Error('Cost ledger has no provisioned profile');
    }
    ledger = openMonthlyAdmission({ path: dbPath, profile, rpc, attestQuoteSources });
    const wallet = await Wallet.fromEncryptedJson(encryptedWallet, password);
    const payer = getAddress(wallet.address);
    if (!Object.values(profile.payers).flat().some(address => getAddress(address) === payer)) {
      throw new Error('Cost wallet is not in the ledger profile');
    }

    function assertOpen() {
      if (closed) throw new Error('Cost wallet is closed');
      const current = lstatSync(dbPath);
      if (current.dev !== original.dev || current.ino !== original.ino) {
        throw new Error('Cost ledger was replaced');
      }
    }

    return Object.freeze({
      payer,
      async signOperatingTransaction({ to, data, nonce, gasLimit, gasPrice }) {
        assertOpen();
        const signed = await ledger.reserveAndSign({ payer, to, data, nonce, gasLimit, gasPrice,
          sign: transaction => {
            assertOpen();
            return wallet.signTransaction(transaction);
          },
        });
        assertOpen();
        return signed;
      },
      async recover(operation) {
        assertOpen();
        const row = reader.prepare('SELECT payer, txhash, raw FROM expense WHERE operation=?').get(operation);
        if (!row || row.payer !== payer) throw new Error('Unknown cost wallet operation');
        if (row.raw) {
          const transaction = Transaction.from(row.raw);
          if (transaction.hash !== row.txhash || transaction.from !== payer) {
            throw new Error('Persisted cost wallet transaction mismatch');
          }
        }
        const status = await ledger.reconcile(operation).catch(error => {
          if (error.message === 'Operating expense already reconciled') return { status: 'ALREADY_RECONCILED', operation };
          throw error;
        });
        return { ...status, hash: row.txhash };
      },
      close() {
        if (closed) return;
        closed = true;
        ledger.close();
        reader.close();
      },
    });
  } catch (error) {
    ledger?.close();
    reader.close();
    throw error;
  }
}
