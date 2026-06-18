const express = require('express');
const router = express.Router();
const RideController = require('../controllers/rideController');
const DriverController = require('../controllers/driverController');

// ─── Ride Routes ──────────────────────────────────────────────────────────────
router.post('/rides', RideController.requestRide);
router.get('/rides', RideController.listRides);
router.get('/rides/:rideId', RideController.getRideStatus);
router.post('/rides/:rideId/accept', RideController.acceptRide);
router.post('/rides/:rideId/reject', RideController.rejectRide);
router.delete('/rides/:rideId', RideController.cancelRide);

// ─── Driver Routes ────────────────────────────────────────────────────────────
router.post('/drivers', DriverController.registerDriver);
router.get('/drivers', DriverController.listDrivers);
router.get('/drivers/nearby', DriverController.getNearbyDrivers);
router.get('/drivers/:driverId', DriverController.getDriver);
router.patch('/drivers/:driverId/location', DriverController.updateLocation);
router.patch('/drivers/:driverId/status', DriverController.updateStatus);

module.exports = router;
