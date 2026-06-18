const mongoose = require('mongoose');

const driverSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  phone: {
    type: String,
    required: true,
    unique: true
  },
  vehicleNumber: {
    type: String,
    required: true,
    unique: true
  },
  vehicleType: {
    type: String,
    enum: ['bike', 'auto', 'sedan', 'suv'],
    default: 'sedan'
  },
  rating: {
    type: Number,
    default: 4.5,
    min: 1,
    max: 5
  },
  status: {
    type: String,
    enum: ['AVAILABLE', 'BUSY', 'OFFLINE', 'ON_TRIP'],
    default: 'AVAILABLE',
    index: true
  },
  location: {
    type: {
      type: String,
      enum: ['Point'],
      required: true,
      default: 'Point'
    },
    coordinates: {
      type: [Number], // [longitude, latitude]
      required: true
    }
  },
  lastLocationUpdate: {
    type: Date,
    default: Date.now
  },
  totalRides: {
    type: Number,
    default: 0
  },
  isActive: {
    type: Boolean,
    default: true
  }
}, {
  timestamps: true
});

// 2dsphere index for geo-based queries
driverSchema.index({ location: '2dsphere' });
driverSchema.index({ status: 1, isActive: 1 });

// Static method: Find nearby available drivers
driverSchema.statics.findNearbyAvailable = async function(longitude, latitude, radiusKm = 5, limit = 10, excludeIds = []) {
  return this.find({
    status: 'AVAILABLE',
    isActive: true,
    _id: { $nin: excludeIds },
    location: {
      $near: {
        $geometry: {
          type: 'Point',
          coordinates: [longitude, latitude]
        },
        $maxDistance: radiusKm * 1000 // Convert km to meters
      }
    }
  }).limit(limit).select('_id name phone vehicleType vehicleNumber rating location status');
};

// Instance method: Update location
driverSchema.methods.updateLocation = async function(longitude, latitude) {
  this.location.coordinates = [longitude, latitude];
  this.lastLocationUpdate = new Date();
  return this.save();
};

// Calculate distance between driver and a point
driverSchema.methods.distanceTo = function(longitude, latitude) {
  const [dLng, dLat] = this.location.coordinates;
  const R = 6371; // Earth's radius in km
  const dLat1 = ((latitude - dLat) * Math.PI) / 180;
  const dLng1 = ((longitude - dLng) * Math.PI) / 180;
  const a =
    Math.sin(dLat1 / 2) * Math.sin(dLat1 / 2) +
    Math.cos((dLat * Math.PI) / 180) *
    Math.cos((latitude * Math.PI) / 180) *
    Math.sin(dLng1 / 2) * Math.sin(dLng1 / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c; // Distance in km
};

module.exports = mongoose.model('Driver', driverSchema);
