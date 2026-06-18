const mongoose = require('mongoose');

// Ride lifecycle states
const RIDE_STATES = {
  REQUESTED: 'REQUESTED',
  SEARCHING: 'SEARCHING',
  ASSIGNED: 'ASSIGNED',
  TIMEOUT: 'TIMEOUT',
  CANCELLED: 'CANCELLED',
  COMPLETED: 'COMPLETED'
};

const rideSchema = new mongoose.Schema({
  riderId: {
    type: String,
    required: true,
    index: true
  },
  riderName: {
    type: String,
    required: true
  },
  riderPhone: {
    type: String,
    required: true
  },
  pickupLocation: {
    type: {
      type: String,
      enum: ['Point'],
      required: true,
      default: 'Point'
    },
    coordinates: {
      type: [Number], // [longitude, latitude]
      required: true
    },
    address: String
  },
  dropLocation: {
    type: {
      type: String,
      enum: ['Point'],
      required: true,
      default: 'Point'
    },
    coordinates: {
      type: [Number],
      required: true
    },
    address: String
  },
  status: {
    type: String,
    enum: Object.values(RIDE_STATES),
    default: RIDE_STATES.REQUESTED,
    index: true
  },

  // ─── Concurrency Control ──────────────────────────────────────────────────
  // MongoDB optimistic locking version key
  version: {
    type: Number,
    default: 0
  },

  // The atomic assignment lock: once set, no other driver can claim this ride
  assignedDriver: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Driver',
    default: null,
    index: true
  },

  // Timestamp of assignment (used for idempotency check)
  assignedAt: {
    type: Date,
    default: null
  },

  // ─── Driver Notification Tracking ─────────────────────────────────────────
  notifiedDrivers: [{
    driverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Driver'
    },
    notifiedAt: { type: Date, default: Date.now },
    response: {
      type: String,
      enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'TIMEOUT'],
      default: 'PENDING'
    },
    respondedAt: Date
  }],

  // ─── Retry Logic ──────────────────────────────────────────────────────────
  retryAttempt: {
    type: Number,
    default: 0
  },
  maxRetryAttempts: {
    type: Number,
    default: 3
  },
  searchedDriverIds: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Driver'
  }],

  // ─── Timing ───────────────────────────────────────────────────────────────
  requestedAt: {
    type: Date,
    default: Date.now
  },
  searchStartedAt: Date,
  timeoutAt: Date,
  completedAt: Date,
  cancelledAt: Date,

  // ─── Fare ─────────────────────────────────────────────────────────────────
  estimatedFare: Number,
  estimatedDistanceKm: Number,
  vehicleType: {
    type: String,
    enum: ['bike', 'auto', 'sedan', 'suv'],
    default: 'sedan'
  }
}, {
  timestamps: true,
  // Enable optimistic concurrency control via __v
  optimisticConcurrency: true
});

// Indexes
rideSchema.index({ pickupLocation: '2dsphere' });
rideSchema.index({ status: 1, requestedAt: -1 });
rideSchema.index({ riderId: 1, status: 1 });

// ─── Computed Properties ──────────────────────────────────────────────────────
rideSchema.virtual('isExpired').get(function() {
  return this.timeoutAt && new Date() > this.timeoutAt;
});

rideSchema.virtual('elapsedSeconds').get(function() {
  return Math.floor((Date.now() - this.requestedAt.getTime()) / 1000);
});

// ─── Instance Methods ─────────────────────────────────────────────────────────
rideSchema.methods.addNotifiedDriver = async function(driverId) {
  const alreadyNotified = this.notifiedDrivers.some(
    nd => nd.driverId.toString() === driverId.toString()
  );
  if (!alreadyNotified) {
    this.notifiedDrivers.push({ driverId, notifiedAt: new Date(), response: 'PENDING' });
    await this.save();
  }
};

rideSchema.methods.updateDriverResponse = async function(driverId, response) {
  const nd = this.notifiedDrivers.find(
    nd => nd.driverId.toString() === driverId.toString()
  );
  if (nd) {
    nd.response = response;
    nd.respondedAt = new Date();
    await this.save();
  }
};

// ─── Static Methods ───────────────────────────────────────────────────────────
rideSchema.statics.STATES = RIDE_STATES;

module.exports = mongoose.model('Ride', rideSchema);
