/**
 * AllocationService — Core Ride Allocation Engine
 * ================================================
 *
 * CONCURRENCY STRATEGY (No Redis):
 * Two-layer defense:
 * Layer 1 — MongoDB Distributed Lock (atomic findOneAndUpdate + upsert)
 * Layer 2 — Atomic CAS: findOneAndUpdate({ assignedDriver: null, status: SEARCHING })
 */

const Ride = require('../models/Ride');
const Driver = require('../models/Driver');
const { DistributedLockService } = require('../utils/distributedLock');
const { sortDriversByDistance, estimateFare, haversineDistance } = require('../utils/geoUtils');
const logger = require('../utils/logger');

const ACCEPTANCE_TIMEOUT_MS = parseInt(process.env.ACCEPTANCE_TIMEOUT_MS) || 30000;
const MAX_DRIVERS_TO_NOTIFY = parseInt(process.env.MAX_DRIVERS_TO_NOTIFY) || 5;
const MAX_RETRY_ATTEMPTS = parseInt(process.env.MAX_RETRY_ATTEMPTS) || 3;
const DRIVER_SEARCH_RADIUS_KM = parseFloat(process.env.DRIVER_SEARCH_RADIUS_KM) || 5;

const activeTimers = new Map();

class AllocationService {

  // ─── 1. INITIATE RIDE REQUEST ─────────────────────────────────────────────

  static async initiateRide(rideData) {
    const {
      riderId, riderName, riderPhone,
      pickupLng, pickupLat, pickupAddress,
      dropLng, dropLat, dropAddress,
      vehicleType = 'sedan'
    } = rideData;

    const distanceKm = haversineDistance(pickupLat, pickupLng, dropLat, dropLng);
    const fare = estimateFare(distanceKm, vehicleType);

    const ride = await Ride.create({
      riderId, riderName, riderPhone,
      pickupLocation: { type: 'Point', coordinates: [pickupLng, pickupLat], address: pickupAddress },
      dropLocation:   { type: 'Point', coordinates: [dropLng, dropLat],     address: dropAddress   },
      vehicleType,
      estimatedFare: fare,
      estimatedDistanceKm: distanceKm,
      status: Ride.STATES.REQUESTED,
      maxRetryAttempts: MAX_RETRY_ATTEMPTS
    });

    logger.info(`Ride CREATED: ${ride._id} | Rider: ${riderName}`);
    await this.searchAndNotifyDrivers(ride);
    return ride;
  }

  // ─── 2. SEARCH & NOTIFY DRIVERS ──────────────────────────────────────────

  static async searchAndNotifyDrivers(ride) {
    const [pickupLng, pickupLat] = ride.pickupLocation.coordinates;
    const searchRadius = DRIVER_SEARCH_RADIUS_KM * (1 + ride.retryAttempt * 0.5);

    logger.info(`Ride ${ride._id} | SEARCHING (attempt ${ride.retryAttempt + 1}) | Radius: ${searchRadius}km`);

    const nearbyDrivers = await Driver.findNearbyAvailable(
      pickupLng, pickupLat, searchRadius,
      MAX_DRIVERS_TO_NOTIFY * 2,
      ride.searchedDriverIds
    );

    if (nearbyDrivers.length === 0) {
      if (ride.retryAttempt >= MAX_RETRY_ATTEMPTS) {
        await this.markRideTimeout(ride._id, 'No drivers available after max retries');
        return;
      }
      logger.warn(`Ride ${ride._id}: No drivers found. Will retry in 5s...`);
      await this.scheduleRetry(ride._id, 5000);
      return;
    }

    const sortedDrivers = sortDriversByDistance(nearbyDrivers, pickupLng, pickupLat);
    const driversToNotify = sortedDrivers.slice(0, MAX_DRIVERS_TO_NOTIFY);
    const driverIds = driversToNotify.map(d => d._id);

    await Ride.findByIdAndUpdate(ride._id, {
      status: Ride.STATES.SEARCHING,
      searchStartedAt: new Date(),
      timeoutAt: new Date(Date.now() + ACCEPTANCE_TIMEOUT_MS),
      $addToSet: { searchedDriverIds: { $each: driverIds } },
      $push: {
        notifiedDrivers: {
          $each: driversToNotify.map(d => ({
            driverId: d._id,
            notifiedAt: new Date(),
            response: 'PENDING'
          }))
        }
      }
    });

    logger.info(`Ride ${ride._id}: Notified ${driversToNotify.length} drivers: ` +
      driversToNotify.map(d => `${d.name}(${d.distanceKm.toFixed(2)}km)`).join(', '));

    this.setAcceptanceTimer(ride._id);
  }

  // ─── 3. DRIVER ACCEPTANCE — CONCURRENCY CRITICAL SECTION ─────────────────

  static async driverAcceptsRide(rideId, driverId) {
    const lockKey = `ride_assignment:${rideId}`;
    const lockOwner = driverId.toString();

    logger.info(`Driver ${driverId} attempting to accept ride ${rideId}`);

    // Validate ride exists and is acceptable
    const rideCheck = await Ride.findById(rideId).select('status assignedDriver');
    if (!rideCheck) {
      return { success: false, reason: 'RIDE_NOT_FOUND', message: 'Ride not found' };
    }
    if (rideCheck.status === Ride.STATES.ASSIGNED) {
      return { success: false, reason: 'RIDE_ALREADY_ASSIGNED', message: 'Ride already assigned to another driver' };
    }
    if (!['SEARCHING', 'REQUESTED'].includes(rideCheck.status)) {
      return { success: false, reason: `RIDE_NOT_AVAILABLE:${rideCheck.status}`, message: `Ride is ${rideCheck.status}` };
    }

    // ── LAYER 1: Acquire distributed lock ────────────────────────────────────
    const lockAcquired = await DistributedLockService.acquireLock(lockKey, lockOwner, 10000);
    if (!lockAcquired) {
      logger.warn(`Driver ${driverId} LOST RACE for ride ${rideId} (lock held)`);
      await this.addOrUpdateDriverResponse(rideId, driverId, 'REJECTED');
      return { success: false, reason: 'RIDE_ALREADY_ASSIGNED', message: 'Another driver was assigned this ride first' };
    }

    try {
      // ── LAYER 2: Atomic CAS update ────────────────────────────────────────
      // Accept from SEARCHING or REQUESTED state (REQUESTED covers fast Postman tests)
      const updatedRide = await Ride.findOneAndUpdate(
        {
          _id: rideId,
          assignedDriver: null,
          status: { $in: [Ride.STATES.SEARCHING, Ride.STATES.REQUESTED] }
        },
        {
          $set: {
            status: Ride.STATES.ASSIGNED,
            assignedDriver: driverId,
            assignedAt: new Date()
          }
        },
        { new: true }
      );

      if (!updatedRide) {
        const latest = await Ride.findById(rideId).select('status assignedDriver');
        const reason = latest?.assignedDriver ? 'RIDE_ALREADY_ASSIGNED' : `RIDE_STATE_CHANGED:${latest?.status}`;
        logger.warn(`Driver ${driverId} CAS FAILED for ride ${rideId}: ${reason}`);
        await this.addOrUpdateDriverResponse(rideId, driverId, 'REJECTED');
        return { success: false, reason, message: 'Ride is no longer available' };
      }

      // ── SUCCESS ────────────────────────────────────────────────────────────
      this.clearAcceptanceTimer(rideId);

      await Driver.findByIdAndUpdate(driverId, { status: 'BUSY', $inc: { totalRides: 1 } });
      await this.addOrUpdateDriverResponse(rideId, driverId, 'ACCEPTED');
      await this.rejectPendingDrivers(rideId, driverId);

      const driver = await Driver.findById(driverId).select('name phone vehicleNumber vehicleType rating');
      logger.info(`✅ Ride ${rideId} ASSIGNED to Driver ${driverId} (${driver?.name})`);

      return { success: true, ride: updatedRide, driver, message: 'Ride successfully assigned' };

    } finally {
      await DistributedLockService.releaseLock(lockKey, lockOwner);
    }
  }

  // ─── 4. DRIVER REJECTION ─────────────────────────────────────────────────

  static async driverRejectsRide(rideId, driverId) {
    const ride = await Ride.findById(rideId);
    if (!ride || !['SEARCHING', 'REQUESTED'].includes(ride.status)) {
      return { success: false, message: 'Ride not in a state that can be rejected' };
    }

    await this.addOrUpdateDriverResponse(rideId, driverId, 'REJECTED');

    const updatedRide = await Ride.findById(rideId);
    const allResponded = updatedRide.notifiedDrivers.length > 0 &&
      updatedRide.notifiedDrivers.every(nd => nd.response !== 'PENDING');

    if (allResponded) {
      logger.info(`Ride ${rideId}: All drivers rejected. Triggering early retry...`);
      this.clearAcceptanceTimer(rideId);
      await this.triggerRetry(rideId);
    }

    logger.info(`Driver ${driverId} rejected ride ${rideId}`);
    return { success: true, message: 'Rejection recorded' };
  }

  // ─── 5. TIMEOUT & RETRY LOGIC ────────────────────────────────────────────

  static setAcceptanceTimer(rideId) {
    this.clearAcceptanceTimer(rideId);
    const timer = setTimeout(async () => {
      logger.warn(`Ride ${rideId}: ACCEPTANCE TIMEOUT`);
      await this.triggerRetry(rideId);
    }, ACCEPTANCE_TIMEOUT_MS);
    activeTimers.set(rideId.toString(), timer);
    logger.debug(`Timer set for ride ${rideId}: ${ACCEPTANCE_TIMEOUT_MS}ms`);
  }

  static clearAcceptanceTimer(rideId) {
    const timer = activeTimers.get(rideId.toString());
    if (timer) {
      clearTimeout(timer);
      activeTimers.delete(rideId.toString());
    }
  }

  static async scheduleRetry(rideId, delayMs = 0) {
    this.clearAcceptanceTimer(rideId);
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    await this.triggerRetry(rideId);
  }

  static async triggerRetry(rideId) {
    const ride = await Ride.findById(rideId);
    if (!ride || ride.status === Ride.STATES.ASSIGNED || ride.status === Ride.STATES.TIMEOUT) return;

    // Mark pending drivers as TIMEOUT
    await Ride.updateOne(
      { _id: rideId },
      { $set: { 'notifiedDrivers.$[elem].response': 'TIMEOUT', 'notifiedDrivers.$[elem].respondedAt': new Date() } },
      { arrayFilters: [{ 'elem.response': 'PENDING' }] }
    );

    if (ride.retryAttempt >= MAX_RETRY_ATTEMPTS) {
      await this.markRideTimeout(rideId, 'Max retry attempts reached');
      return;
    }

    const updatedRide = await Ride.findByIdAndUpdate(
      rideId,
      { $inc: { retryAttempt: 1 }, status: Ride.STATES.SEARCHING },
      { new: true }
    );
    logger.info(`Ride ${rideId}: Retry attempt ${updatedRide.retryAttempt}/${MAX_RETRY_ATTEMPTS}`);
    await this.searchAndNotifyDrivers(updatedRide);
  }

  static async markRideTimeout(rideId, reason = 'Timeout') {
    await Ride.findByIdAndUpdate(rideId, { status: Ride.STATES.TIMEOUT, timeoutAt: new Date() });
    this.clearAcceptanceTimer(rideId);
    logger.error(`Ride ${rideId}: TIMEOUT — ${reason}`);
  }

  // ─── 6. IDEMPOTENCY HELPERS ──────────────────────────────────────────────

  /**
   * Returns true ONLY if this driver has already successfully ACCEPTED this ride.
   * Drivers not in notifiedDrivers (manual Postman test) are allowed through.
   * Drivers who REJECTED can still try again in test scenarios.
   */
  static async hasDriverAlreadyResponded(rideId, driverId) {
    // Case 1: Ride is already assigned to this exact driver
    const assignedToMe = await Ride.findOne({ _id: rideId, assignedDriver: driverId });
    if (assignedToMe) return true;

    // Case 2: Driver entry exists and already ACCEPTED
    const ride = await Ride.findOne(
      { _id: rideId, 'notifiedDrivers.driverId': driverId },
      { 'notifiedDrivers.$': 1 }
    );
    if (!ride || !ride.notifiedDrivers.length) return false; // not in list → allow
    return ride.notifiedDrivers[0].response === 'ACCEPTED';
  }

  /**
   * Add driver to notifiedDrivers if not present, or update their response if present.
   * This ensures Postman manual tests work even if driver wasn't auto-notified.
   */
  static async addOrUpdateDriverResponse(rideId, driverId, response) {
    // Try updating existing entry
    const updateResult = await Ride.updateOne(
      { _id: rideId, 'notifiedDrivers.driverId': driverId },
      {
        $set: {
          'notifiedDrivers.$.response': response,
          'notifiedDrivers.$.respondedAt': new Date()
        }
      }
    );

    // If driver not in array yet, add them (covers direct Postman acceptance)
    if (updateResult.matchedCount === 0) {
      await Ride.updateOne(
        { _id: rideId },
        {
          $push: {
            notifiedDrivers: {
              driverId,
              notifiedAt: new Date(),
              response,
              respondedAt: new Date()
            }
          }
        }
      );
    }
  }

  static async rejectPendingDrivers(rideId, assignedDriverId) {
    await Ride.updateOne(
      { _id: rideId },
      { $set: { 'notifiedDrivers.$[elem].response': 'REJECTED', 'notifiedDrivers.$[elem].respondedAt': new Date() } },
      { arrayFilters: [{ 'elem.response': 'PENDING', 'elem.driverId': { $ne: assignedDriverId } }] }
    );
  }

  // ─── 7. QUERY HELPERS ────────────────────────────────────────────────────

  static async getRideStatus(rideId) {
    return Ride.findById(rideId)
      .populate('assignedDriver', 'name phone vehicleNumber vehicleType rating location')
      .populate('notifiedDrivers.driverId', 'name phone');
  }

  static async cancelRide(rideId, riderId) {
    const ride = await Ride.findOne({ _id: rideId, riderId });
    if (!ride) return { success: false, message: 'Ride not found' };
    if ([Ride.STATES.ASSIGNED, Ride.STATES.COMPLETED].includes(ride.status)) {
      return { success: false, message: 'Cannot cancel assigned/completed ride' };
    }
    this.clearAcceptanceTimer(rideId);
    await Ride.findByIdAndUpdate(rideId, { status: Ride.STATES.CANCELLED, cancelledAt: new Date() });
    if (ride.assignedDriver) {
      await Driver.findByIdAndUpdate(ride.assignedDriver, { status: 'AVAILABLE' });
    }
    return { success: true, message: 'Ride cancelled' };
  }

  static getActiveTimerCount() {
    return activeTimers.size;
  }
}

module.exports = AllocationService;
