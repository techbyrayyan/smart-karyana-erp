import mongoose from 'mongoose';

export class TransactionUnsupportedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TransactionUnsupportedError';
    this.statusCode = 503;
    this.code = 'TRANSACTIONS_UNSUPPORTED';
  }
}

const TRANSACTION_TOPOLOGIES = new Set([
  'ReplicaSetWithPrimary',
  'ReplicaSetNoPrimary',
  'Sharded',
  'LoadBalanced',
]);

/**
 * Inspect live MongoDB connection topology and wire protocol / hello command
 * to verify whether multi-document ACID transactions are genuinely supported.
 * Never simulates a transaction when unsupported.
 */
export async function checkTransactionSupport(connection = mongoose.connection) {
  if (!connection || connection.readyState !== 1) {
    return {
      supported: false,
      topologyType: 'Disconnected',
      reason: 'MongoDB connection is not active.',
    };
  }

  try {
    const client = typeof connection.getClient === 'function' ? connection.getClient() : connection.client;
    const topologyType = client?.topology?.description?.type || 'Unknown';

    if (TRANSACTION_TOPOLOGIES.has(topologyType)) {
      return {
        supported: true,
        topologyType,
        reason: null,
      };
    }

    // Fallback: query server hello/isMaster directly
    if (connection.db) {
      let hello = null;
      try {
        hello = await connection.db.admin().command({ hello: 1 });
      } catch {
        hello = await connection.db.admin().command({ isMaster: 1 });
      }

      const isReplicaOrSharded = Boolean(hello?.setName) || hello?.msg === 'isdbgrid';
      const maxWireVersion = Number(hello?.maxWireVersion) || 0;

      if (isReplicaOrSharded && maxWireVersion >= 7) {
        return {
          supported: true,
          topologyType: hello?.msg === 'isdbgrid' ? 'Sharded' : 'ReplicaSet',
          maxWireVersion,
          reason: null,
        };
      }

      return {
        supported: false,
        topologyType,
        maxWireVersion,
        reason: isReplicaOrSharded
          ? `MongoDB wire version (${maxWireVersion}) is too old for multi-document transactions (requires MongoDB 4.0+ / wire version >= 7).`
          : 'MongoDB deployment is running as a standalone node (no replica set). Multi-document transactions require a MongoDB Atlas cluster or replica set.',
      };
    }

    return {
      supported: false,
      topologyType,
      reason: `MongoDB topology "${topologyType}" does not support multi-document transactions.`,
    };
  } catch (err) {
    return {
      supported: false,
      topologyType: 'Unknown',
      reason: `Unable to verify MongoDB transaction support: ${err.message}`,
    };
  }
}

/**
 * Execute workFn atomically inside a real MongoDB transaction using a shared ClientSession.
 * Automatically aborts & rolls back on error.
 * Fails loudly with TransactionUnsupportedError if the database does not support transactions.
 */
export async function runInTransaction(workFn, { connection = mongoose.connection } = {}) {
  const support = await checkTransactionSupport(connection);
  if (!support.supported) {
    throw new TransactionUnsupportedError(
      support.reason || 'MongoDB deployment does not support multi-document transactions.'
    );
  }

  const session = await connection.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await workFn(session);
    });
    return {
      result,
      transactionUsed: true,
      topologyType: support.topologyType,
    };
  } finally {
    await session.endSession();
  }
}
