const Driver = require('../models/Driver');
const { validateCoordinates } = require('../utils/geoUtils');

class DriverController {

  // POST /api/drivers — Register a driver
  static async registerDriver(req, res) {
    const { name, phone, vehicleNumber, vehicleType, lng, lat } = req.body;

    if (!name || !phone || !vehicleNumber) {
      return res.status(400).json({ error: 'name, phone, vehicleNumber are required' });
    }
    if (!validateCoordinates(lng, lat)) {
      return res.status(400).json({ error: 'Valid lng and lat are required' });
    }

    const driver = await Driver.create({
      name, phone, vehicleNumber, vehicleType,
      location: { type: 'Point', coordinates: [lng, lat] }
    });

    res.status(201).json({ message: 'Driver registered', driver });
  }

  // PATCH /api/drivers/:driverId/location — Update driver location
  static async updateLocation(req, res) {
    const { lng, lat } = req.body;
    if (!validateCoordinates(lng, lat)) {
      return res.status(400).json({ error: 'Valid lng and lat are required' });
    }

    const driver = await Driver.findByIdAndUpdate(
      req.params.driverId,
      {
        'location.coordinates': [lng, lat],
        lastLocationUpdate: new Date()
      },
      { new: true }
    );

    if (!driver) return res.status(404).json({ error: 'Driver not found' });
    res.json({ message: 'Location updated', location: driver.location });
  }

  // PATCH /api/drivers/:driverId/status — Update driver status
  static async updateStatus(req, res) {
    const { status } = req.body;
    const validStatuses = ['AVAILABLE', 'OFFLINE', 'ON_TRIP'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${validStatuses.join(', ')}` });
    }

    const driver = await Driver.findByIdAndUpdate(
      req.params.driverId,
      { status },
      { new: true }
    );

    if (!driver) return res.status(404).json({ error: 'Driver not found' });
    res.json({ message: 'Status updated', status: driver.status });
  }

  // GET /api/drivers/nearby — Find nearby available drivers
  static async getNearbyDrivers(req, res) {
    const { lng, lat, radius = 5 } = req.query;
    if (!validateCoordinates(parseFloat(lng), parseFloat(lat))) {
      return res.status(400).json({ error: 'Valid lng and lat query params are required' });
    }

    const drivers = await Driver.findNearbyAvailable(
      parseFloat(lng), parseFloat(lat),
      parseFloat(radius), 20
    );

    res.json({ count: drivers.length, drivers });
  }

  // GET /api/drivers/:driverId — Get driver profile
  static async getDriver(req, res) {
    const driver = await Driver.findById(req.params.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver not found' });
    res.json(driver);
  }

  // GET /api/drivers — List all drivers
  static async listDrivers(req, res) {
    const { status } = req.query;
    const filter = { isActive: true };
    if (status) filter.status = status;
    const drivers = await Driver.find(filter).sort({ createdAt: -1 });
    res.json({ count: drivers.length, drivers });
  }
}

module.exports = DriverController;
