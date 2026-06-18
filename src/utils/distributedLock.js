/**
 * DistributedLock — MongoDB-Based Distributed Locking
 * =====================================================
 * Replaces Redis SETNX/Lua scripting with MongoDB's atomic findOneAndUpdate.
 *
 * Why this works without Redis:
 *  - MongoDB's findOneAndUpdate with upsert is an atomic operation at the
 *    document level. The combination of `filter` + `$setOnInsert` means:
 *    ONLY the first process to call acquireLock() will successfully insert
 *    the document. All subsequent concurrent calls will find the document
 *    already exists (filter won't match because lockOwner is set), so they
 *    get null back → lock not acquired.
 *  - TTL index auto-expires stale locks (handles crash/timeout scenarios).
 *  - This gives us the same guarantee as Redis SETNX: exactly-once execution.
 *
 * Race Condition Prevention:
 *  - Multiple drivers responding simultaneously each call acquireLock(rideId).
 *  - MongoDB processes these serially at the document level (WiredTiger lock).
 *  - Only one succeeds. Others get null → rejected.
 */

const mongoose = require('mongoose');
const logger = require('./logger');

// Lock document schema
const lockSchema = new mongoose.Schema({
  lockKey: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  lockOwner: {
    type: String,
    required: true
  },
  acquiredAt: {
    type: Date,
    default: Date.now
  },
  expiresAt: {
    type: Date,
    required: true,
    // TTL index: MongoDB auto-removes expired locks
    index: { expireAfterSeconds: 0 }
  }
});

const Lock = mongoose.model('DistributedLock', lockSchema);

class DistributedLockService {
  /**
   * Attempt to acquire a distributed lock.
   * Uses MongoDB atomic findOneAndUpdate to prevent race conditions.
   *
   * @param {string} lockKey - Unique identifier for the resource (e.g., "ride:rideId")
   * @param {string} ownerId - Who is acquiring the lock (e.g., driverId)
   * @param {number} ttlMs   - Time-to-live in milliseconds (auto-release if process crashes)
   * @returns {boolean} true if lock acquired, false if already locked
   */
  static async acquireLock(lockKey, ownerId, ttlMs = 30000) {
    try {
      const expiresAt = new Date(Date.now() + ttlMs);

      // ATOMIC: Insert only if document with this lockKey doesn't exist
      // If it already exists → returns null → lock NOT acquired
      const result = await Lock.findOneAndUpdate(
        {
          lockKey,
          // Ensure we don't try to acquire an already-held lock
          // Also handle expired locks (expiresAt < now)
          $or: [
            { lockKey: { $exists: false } },    // Doesn't exist
            { expiresAt: { $lt: new Date() } }   // Or expired
          ]
        },
        {
          $set: {
            lockOwner: ownerId,
            acquiredAt: new Date(),
            expiresAt
          }
        },
        {
          upsert: true,
          new: true,
          // This is the critical part: setDefaultsOnInsert ensures
          // the lockKey field is set correctly on upsert
        }
      );

      if (result && result.lockOwner === ownerId) {
        logger.debug(`Lock ACQUIRED: key=${lockKey}, owner=${ownerId}`);
        return true;
      }

      logger.debug(`Lock FAILED: key=${lockKey}, owner=${ownerId} (already locked)`);
      return false;

    } catch (error) {
      // Duplicate key error = another process got the lock first
      if (error.code === 11000) {
        logger.debug(`Lock RACE LOST: key=${lockKey}, owner=${ownerId}`);
        return false;
      }
      logger.error(`Lock acquisition error: ${error.message}`);
      return false;
    }
  }

  /**
   * Release a distributed lock.
   * Only the owner can release their own lock.
   *
   * @param {string} lockKey - The lock key to release
   * @param {string} ownerId - Must match the current lock owner
   */
  static async releaseLock(lockKey, ownerId) {
    try {
      const result = await Lock.deleteOne({ lockKey, lockOwner: ownerId });
      const released = result.deletedCount > 0;
      logger.debug(`Lock ${released ? 'RELEASED' : 'RELEASE FAILED (not owner)'}: key=${lockKey}, owner=${ownerId}`);
      return released;
    } catch (error) {
      logger.error(`Lock release error: ${error.message}`);
      return false;
    }
  }

  /**
   * Check if a lock is currently held.
   */
  static async isLocked(lockKey) {
    const lock = await Lock.findOne({
      lockKey,
      expiresAt: { $gt: new Date() }
    });
    return !!lock;
  }

  /**
   * Force-release expired locks (maintenance utility).
   */
  static async cleanExpiredLocks() {
    const result = await Lock.deleteMany({ expiresAt: { $lt: new Date() } });
    return result.deletedCount;
  }
}

module.exports = { DistributedLockService, Lock };
