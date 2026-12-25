const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { parentPort, workerData } = require('node:worker_threads');

const CLEANUP_BATCH_LIMIT = 200;
const CLEANUP_MAX_BATCHES = 10;

const {
  dbPath,
  roomTtlMs,
  pairingTtlMs,
  touchThresholdMs,
  maxCiphertextChars,
  maxWrappedSecretChars,
} = workerData;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
}

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA temp_store = MEMORY;');
db.exec(`
  CREATE TABLE IF NOT EXISTS sync_rooms (
    room_id TEXT PRIMARY KEY,
    write_token_hash TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    ciphertext TEXT NOT NULL,
    payload_sha256 TEXT NOT NULL,
    byte_length INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sync_rooms_expires_at ON sync_rooms(expires_at);

  CREATE TABLE IF NOT EXISTS sync_pairings (
    pairing_id TEXT PRIMARY KEY,
    wrapped_secret TEXT NOT NULL,
    room_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    claimed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_sync_pairings_expires_at ON sync_pairings(expires_at);
`);

const stmtGetRoom = db.prepare(
  'SELECT room_id, write_token_hash, revision, ciphertext, payload_sha256, byte_length, created_at, updated_at, expires_at FROM sync_rooms WHERE room_id = ?',
);
const stmtGetRoomMeta = db.prepare(
  'SELECT room_id, write_token_hash, revision, payload_sha256, updated_at, expires_at FROM sync_rooms WHERE room_id = ?',
);
const stmtInsertRoom = db.prepare(
  'INSERT INTO sync_rooms (room_id, write_token_hash, revision, ciphertext, payload_sha256, byte_length, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
);
const stmtUpdateRoom = db.prepare(
  'UPDATE sync_rooms SET revision = ?, ciphertext = ?, payload_sha256 = ?, byte_length = ?, updated_at = ?, expires_at = ? WHERE room_id = ?',
);
const stmtTouchRoom = db.prepare('UPDATE sync_rooms SET expires_at = ? WHERE room_id = ?');
const stmtDeleteRoom = db.prepare('DELETE FROM sync_rooms WHERE room_id = ?');
const stmtDeleteExpiredRoomsBatch = db.prepare(
  `DELETE FROM sync_rooms WHERE room_id IN (SELECT room_id FROM sync_rooms WHERE expires_at <= ? LIMIT ${CLEANUP_BATCH_LIMIT})`,
);

const stmtUpsertPairing = db.prepare(
  'INSERT INTO sync_pairings (pairing_id, wrapped_secret, room_id, created_at, expires_at, claimed_at) VALUES (?, ?, ?, ?, ?, NULL) ON CONFLICT(pairing_id) DO UPDATE SET wrapped_secret = excluded.wrapped_secret, room_id = excluded.room_id, created_at = excluded.created_at, expires_at = excluded.expires_at, claimed_at = NULL',
);
const stmtGetPairing = db.prepare(
  'SELECT pairing_id, wrapped_secret, room_id, created_at, expires_at, claimed_at FROM sync_pairings WHERE pairing_id = ?',
);
const stmtClaimPairing = db.prepare(
  "UPDATE sync_pairings SET claimed_at = ?, wrapped_secret = '' WHERE pairing_id = ?",
);
const stmtDeletePairing = db.prepare('DELETE FROM sync_pairings WHERE pairing_id = ?');
const stmtDeleteExpiredPairingsForRoom = db.prepare(
  'DELETE FROM sync_pairings WHERE room_id = ? AND expires_at <= ?',
);
const stmtDeleteExpiredPairingsBatch = db.prepare(
  `DELETE FROM sync_pairings WHERE pairing_id IN (SELECT pairing_id FROM sync_pairings WHERE expires_at <= ? LIMIT ${CLEANUP_BATCH_LIMIT})`,
);

function withImmediateTransaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

// Throttle TTL updates so frequent GET requests stay read-only until enough time has elapsed.
function maybeTouchRoom(room, now) {
  if (room.expires_at - now <= roomTtlMs - touchThresholdMs) {
    const nextExpiresAt = now + roomTtlMs;
    stmtTouchRoom.run(nextExpiresAt, room.room_id);
    return nextExpiresAt;
  }
  return room.expires_at;
}

function authenticateRoom(roomId, token, now, { includeCiphertext }) {
  const row = includeCiphertext ? stmtGetRoom.get(roomId) : stmtGetRoomMeta.get(roomId);
  if (!row) {
    return { status: 404, error: 'room_not_found' };
  }
  if (row.expires_at <= now) {
    stmtDeleteRoom.run(roomId);
    return { status: 404, error: 'room_not_found' };
  }
  if (!timingSafeEqualHex(sha256Hex(token), row.write_token_hash)) {
    return { status: 401, error: 'invalid_token' };
  }
  return { status: 200, room: row };
}

function runBatchedCleanup(now) {
  let deletedRooms = 0;
  let deletedPairings = 0;
  for (let i = 0; i < CLEANUP_MAX_BATCHES; i++) {
    const res = stmtDeleteExpiredRoomsBatch.run(now);
    const changes = Number(res.changes) || 0;
    deletedRooms += changes;
    if (changes < CLEANUP_BATCH_LIMIT) break;
  }
  for (let i = 0; i < CLEANUP_MAX_BATCHES; i++) {
    const res = stmtDeleteExpiredPairingsBatch.run(now);
    const changes = Number(res.changes) || 0;
    deletedPairings += changes;
    if (changes < CLEANUP_BATCH_LIMIT) break;
  }
  return { deletedRooms, deletedPairings };
}

function handleOperation(op, payload, now) {
  if (op === 'getRoomMeta') {
    const { roomId, token } = payload;
    const auth = authenticateRoom(roomId, token, now, { includeCiphertext: false });
    if (auth.error) {
      return { status: auth.status, body: { error: auth.error, serverTime: now } };
    }
    const expiresAt = maybeTouchRoom(auth.room, now);
    return {
      status: 200,
      body: {
        roomId,
        revision: auth.room.revision,
        payloadSha256: auth.room.payload_sha256,
        updatedAt: auth.room.updated_at,
        expiresAt,
        serverTime: now,
      },
    };
  }

  if (op === 'getRoom') {
    const { roomId, token, sinceRevision } = payload;
    const auth = authenticateRoom(roomId, token, now, { includeCiphertext: true });
    if (auth.error) {
      return { status: auth.status, body: { error: auth.error, serverTime: now } };
    }
    const expiresAt = maybeTouchRoom(auth.room, now);
    if (sinceRevision !== null && sinceRevision === auth.room.revision) {
      return {
        status: 200,
        body: {
          upToDate: true,
          roomId,
          revision: auth.room.revision,
          payloadSha256: auth.room.payload_sha256,
          updatedAt: auth.room.updated_at,
          expiresAt,
          serverTime: now,
        },
      };
    }
    return {
      status: 200,
      body: {
        upToDate: false,
        roomId,
        revision: auth.room.revision,
        ciphertext: auth.room.ciphertext,
        payloadSha256: auth.room.payload_sha256,
        updatedAt: auth.room.updated_at,
        expiresAt,
        serverTime: now,
      },
    };
  }

  if (op === 'putRoom') {
    const { roomId, token, baseRevision, ciphertext, payloadSha256, allowCreate } = payload;
    if (ciphertext.length > maxCiphertextChars) {
      return { status: 400, body: { error: 'invalid_payload', serverTime: now } };
    }
    // Hash large ciphertexts on the worker thread so hashing never stalls HLS proxying.
    if (sha256Hex(ciphertext) !== payloadSha256) {
      return { status: 400, body: { error: 'checksum_mismatch', serverTime: now } };
    }

    const tokenHash = sha256Hex(token);
    const byteLength = Buffer.byteLength(ciphertext, 'utf8');
    const expiresAt = now + roomTtlMs;

    return withImmediateTransaction(() => {
      let existing = stmtGetRoom.get(roomId);
      if (existing && existing.expires_at <= now) {
        stmtDeleteRoom.run(roomId);
        existing = undefined;
      }

      if (!existing) {
        if (baseRevision !== 0 && allowCreate !== true) {
          return { status: 404, body: { error: 'room_not_found', serverTime: now } };
        }
        stmtInsertRoom.run(
          roomId,
          tokenHash,
          1,
          ciphertext,
          payloadSha256,
          byteLength,
          now,
          now,
          expiresAt,
        );
        return {
          status: 201,
          body: {
            roomId,
            revision: 1,
            payloadSha256,
            updatedAt: now,
            expiresAt,
            serverTime: now,
          },
        };
      }

      if (!timingSafeEqualHex(tokenHash, existing.write_token_hash)) {
        return { status: 401, body: { error: 'invalid_token', serverTime: now } };
      }

      if (existing.revision !== baseRevision) {
        const currentExpiresAt = maybeTouchRoom(existing, now);
        return {
          status: 409,
          body: {
            error: 'revision_conflict',
            roomId,
            revision: existing.revision,
            ciphertext: existing.ciphertext,
            payloadSha256: existing.payload_sha256,
            updatedAt: existing.updated_at,
            expiresAt: currentExpiresAt,
            serverTime: now,
          },
        };
      }

      const nextRevision = baseRevision + 1;
      stmtUpdateRoom.run(
        nextRevision,
        ciphertext,
        payloadSha256,
        byteLength,
        now,
        expiresAt,
        roomId,
      );
      return {
        status: 200,
        body: {
          roomId,
          revision: nextRevision,
          payloadSha256,
          updatedAt: now,
          expiresAt,
          serverTime: now,
        },
      };
    });
  }

  if (op === 'createPairing') {
    const { pairingId, roomId, token, wrappedSecret } = payload;
    if (wrappedSecret.length > maxWrappedSecretChars) {
      return { status: 400, body: { error: 'invalid_pairing_request', serverTime: now } };
    }
    const auth = authenticateRoom(roomId, token, now, { includeCiphertext: false });
    if (auth.error) {
      return { status: auth.status, body: { error: auth.error, serverTime: now } };
    }
    const expiresAt = now + pairingTtlMs;
    withImmediateTransaction(() => {
      stmtDeleteExpiredPairingsForRoom.run(roomId, now);
      stmtUpsertPairing.run(pairingId, wrappedSecret, roomId, now, expiresAt);
      maybeTouchRoom(auth.room, now);
    });
    return {
      status: 201,
      body: { pairingId, expiresAt, serverTime: now },
    };
  }

  if (op === 'getPairingStatus') {
    const { pairingId, token } = payload;
    const pairing = stmtGetPairing.get(pairingId);
    if (!pairing) {
      return { status: 404, body: { error: 'pairing_expired', serverTime: now } };
    }
    const auth = authenticateRoom(pairing.room_id, token, now, { includeCiphertext: false });
    if (auth.error) {
      return { status: auth.status, body: { error: auth.error, serverTime: now } };
    }
    if (pairing.claimed_at === null && pairing.expires_at <= now) {
      stmtDeletePairing.run(pairingId);
      return { status: 404, body: { error: 'pairing_expired', serverTime: now } };
    }
    return {
      status: 200,
      body: {
        claimed: pairing.claimed_at !== null,
        claimedAt: pairing.claimed_at,
        expiresAt: pairing.expires_at,
        roomRevision: auth.room.revision,
        serverTime: now,
      },
    };
  }

  if (op === 'claimPairing') {
    const { pairingId } = payload;
    const wrappedSecret = withImmediateTransaction(() => {
      const pairing = stmtGetPairing.get(pairingId);
      if (!pairing || pairing.claimed_at !== null || pairing.expires_at <= now) {
        return null;
      }
      // Clear wrapped_secret on claim so the pairing payload can only be read once.
      stmtClaimPairing.run(now, pairingId);
      return pairing.wrapped_secret;
    });
    if (!wrappedSecret) {
      return { status: 404, body: { error: 'pairing_invalid_or_expired', serverTime: now } };
    }
    return { status: 200, body: { wrappedSecret, serverTime: now } };
  }

  if (op === 'deletePairing') {
    const { pairingId, token } = payload;
    const pairing = stmtGetPairing.get(pairingId);
    if (!pairing) {
      return { status: 200, body: { deleted: true, serverTime: now } };
    }
    const auth = authenticateRoom(pairing.room_id, token, now, { includeCiphertext: false });
    if (auth.error && auth.status === 401) {
      return { status: 401, body: { error: auth.error, serverTime: now } };
    }
    stmtDeletePairing.run(pairingId);
    return { status: 200, body: { deleted: true, serverTime: now } };
  }

  if (op === 'cleanup') {
    const result = runBatchedCleanup(now);
    return { ok: true, ...result };
  }

  return { status: 500, body: { error: 'unknown_op', serverTime: now } };
}

parentPort.on('message', msg => {
  const { id, op, payload, now } = msg || {};
  if (op === 'close') {
    try {
      db.close();
    } catch {}
    parentPort.postMessage({ id, ok: true });
    process.exit(0);
    return;
  }

  try {
    const result = handleOperation(op, payload, now);
    parentPort.postMessage({ id, ...result });
  } catch (err) {
    parentPort.postMessage({
      id,
      status: 500,
      body: { error: 'internal_error', serverTime: now },
      debugError: err && err.message ? err.message : String(err),
    });
  }
});
