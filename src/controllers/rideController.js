const AllocationService = require('../services/allocationService');
const Ride = require('../models/Ride');
const { validateCoordinates } = require('../utils/geoUtils');
const logger = require('../utils/logger');

class RideController {

  // POST /api/rides — Request a new ride
  static async requestRide(req, res) {
    const {
      riderId, riderName, riderPhone,
      pickupLng, pickupLat, pickupAddress,
      dropLng, dropLat, dropAddress,
      vehicleType
    } = req.body;

    // Validation
    if (!riderId || !riderName || !riderPhone) {
      return res.status(400).json({ error: 'riderId, riderName, riderPhone are required' });
    }
    if (!validateCoordinates(pickupLng, pickupLat) || !validateCoordinates(dropLng, dropLat)) {
      return res.status(400).json({ error: 'Invalid coordinates. Provide valid lng/lat for pickup and drop.' });
    }

    // Check for existing active ride
    const existingRide = await Ride.findOne({
      riderId,
      status: { $in: [Ride.STATES.REQUESTED, Ride.STATES.SEARCHING, Ride.STATES.ASSIGNED] }
    });
    if (existingRide) {
      return res.status(409).json({
        error: 'You already have an active ride',
        rideId: existingRide._id,
        status: existingRide.status
      });
    }

    const ride = await AllocationService.initiateRide({
      riderId, riderName, riderPhone,
      pickupLng, pickupLat, pickupAddress,
      dropLng, dropLat, dropAddress,
      vehicleType
    });

    res.status(201).json({
      message: 'Ride requested. Searching for nearby drivers...',
      rideId: ride._id,
      status: ride.status,
      estimatedFare: ride.estimatedFare,
      estimatedDistanceKm: ride.estimatedDistanceKm?.toFixed(2)
    });
  }

  // POST /api/rides/:rideId/accept — Driver accepts ride
  static async acceptRide(req, res) {
    const { rideId } = req.params;
    const { driverId } = req.body;

    if (!driverId) {
      return res.status(400).json({ error: 'driverId is required' });
    }

    // Idempotency check: has this driver already responded?
    const alreadyResponded = await AllocationService.hasDriverAlreadyResponded(rideId, driverId);
    if (alreadyResponded) {
      logger.info(`Idempotent duplicate acceptance ignored: ride=${rideId}, driver=${driverId}`);
      const ride = await AllocationService.getRideStatus(rideId);
      const isThisDriverAssigned = ride?.assignedDriver?._id?.toString() === driverId;
      return res.status(200).json({
        message: isThisDriverAssigned
          ? 'You have already been assigned this ride (idempotent response)'
          : 'Your previous response has already been recorded',
        alreadyProcessed: true,
        assigned: isThisDriverAssigned
      });
    }

    const result = await AllocationService.driverAcceptsRide(rideId, driverId);

    if (result.success) {
      return res.status(200).json({
        message: result.message,
        rideId,
        driver: result.driver,
        assignedAt: result.ride.assignedAt
      });
    } else {
      return res.status(409).json({
        message: result.message,
        reason: result.reason
      });
    }
  }

  // POST /api/rides/:rideId/reject — Driver rejects ride
  static async rejectRide(req, res) {
    const { rideId } = req.params;
    const { driverId } = req.body;

    if (!driverId) {
      return res.status(400).json({ error: 'driverId is required' });
    }

    const result = await AllocationService.driverRejectsRide(rideId, driverId);
    res.json(result);
  }

  // DELETE /api/rides/:rideId — Cancel ride
  static async cancelRide(req, res) {
    const { rideId } = req.params;
    const { riderId } = req.body;

    if (!riderId) {
      return res.status(400).json({ error: 'riderId is required' });
    }

    const result = await AllocationService.cancelRide(rideId, riderId);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  }

  // GET /api/rides/:rideId — Get ride status
  static async getRideStatus(req, res) {
    const ride = await AllocationService.getRideStatus(req.params.rideId);
    if (!ride) return res.status(404).json({ error: 'Ride not found' });
    res.json(ride);
  }

  // GET /api/rides — List rides with filters
  static async listRides(req, res) {
    const { status, riderId, page = 1, limit = 20 } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (riderId) filter.riderId = riderId;

    const rides = await Ride.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit))
      .populate('assignedDriver', 'name phone vehicleType');

    const total = await Ride.countDocuments(filter);

    res.json({
      rides,
      pagination: { page: parseInt(page), limit: parseInt(limit), total, pages: Math.ceil(total / limit) }
    });
  }
}

module.exports = RideController;
