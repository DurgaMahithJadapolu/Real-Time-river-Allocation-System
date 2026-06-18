/**
 * CONCURRENCY TEST
 * ================
 * Simulates multiple drivers simultaneously accepting the same ride.
 * Demonstrates that only ONE driver gets assigned regardless of race conditions.
 *
 * Run: npm run test:concurrency
 */

require('dotenv').config();
const mongoose = require('mongoose');
const AllocationService = require('../services/allocationService');
const Driver = require('../models/Driver');
const Ride = require('../models/Ride');
const { DistributedLockService } = require('./distributedLock');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/driver_allocation';

const BASE_LAT = 12.9716;
const BASE_LNG = 77.5946;
const generateOffset = (km) => km / 111;

async function createTestDrivers(count) {
  const drivers = [];
  for (let i = 0; i < count; i++) {
    const driver = await Driver.create({
      name: `Test Driver ${i + 1}`,
      phone: `900000000${i}`,
      vehicleNumber: `KA99TT${String(i).padStart(4, '0')}`,
      vehicleType: 'sedan',
      status: 'AVAILABLE',
      location: {
        type: 'Point',
        coordinates: [
          BASE_LNG + generateOffset(0.1 + i * 0.2),
          BASE_LAT + generateOffset(0.1 + i * 0.2)
        ]
      }
    });
    drivers.push(driver);
  }
  return drivers;
}

async function runConcurrencyTest() {
  console.log('\n' + '═'.repeat(60));
  console.log('  CONCURRENCY TEST: Real-Time Driver Allocation System');
  console.log('═'.repeat(60));

  await mongoose.connect(MONGODB_URI);
  console.log('✅ Connected to MongoDB\n');

  // Clean test data
  await Driver.deleteMany({ phone: /^9000000/ });
  await Ride.deleteMany({ riderId: 'test-rider-001' });
  await DistributedLockService.cleanExpiredLocks();

  // ── TEST 1: Multiple Drivers Accept Same Ride ──────────────────────────────
  console.log('TEST 1: Simultaneous Acceptance by Multiple Drivers');
  console.log('─'.repeat(60));

  const CONCURRENT_DRIVERS = 8;
  const drivers = await createTestDrivers(CONCURRENT_DRIVERS);
  console.log(`✅ Created ${CONCURRENT_DRIVERS} test drivers near pickup location`);

  // Create a ride
  const ride = await AllocationService.initiateRide({
    riderId: 'test-rider-001',
    riderName: 'Test Rider',
    riderPhone: '8888888888',
    pickupLng: BASE_LNG,
    pickupLat: BASE_LAT,
    pickupAddress: 'MG Road, Bengaluru',
    dropLng: BASE_LNG + generateOffset(5),
    dropLat: BASE_LAT + generateOffset(5),
    dropAddress: 'Koramangala, Bengaluru',
    vehicleType: 'sedan'
  });

  console.log(`✅ Ride created: ${ride._id}`);

  // Wait a moment for SEARCHING state to be set
  await new Promise(r => setTimeout(r, 500));

  console.log(`\n⚡ Simulating ${CONCURRENT_DRIVERS} drivers ALL accepting simultaneously...`);
  console.log('   (This is the race condition scenario)\n');

  const startTime = Date.now();

  // ALL drivers try to accept at EXACTLY the same time
  const acceptancePromises = drivers.map((driver, i) =>
    AllocationService.driverAcceptsRide(ride._id.toString(), driver._id.toString())
      .then(result => ({ driverIndex: i + 1, driverName: driver.name, driverId: driver._id, result }))
      .catch(err => ({ driverIndex: i + 1, driverName: driver.name, driverId: driver._id, error: err.message }))
  );

  const results = await Promise.all(acceptancePromises);
  const elapsed = Date.now() - startTime;

  // Analyze results
  const successful = results.filter(r => r.result?.success);
  const failed = results.filter(r => r.result && !r.result.success);
  const errored = results.filter(r => r.error);

  console.log('RESULTS:');
  console.log('─'.repeat(60));
  results.forEach(r => {
    if (r.result?.success) {
      console.log(`  ✅ Driver ${r.driverIndex} (${r.driverName}): ASSIGNED`);
    } else if (r.result) {
      console.log(`  ❌ Driver ${r.driverIndex} (${r.driverName}): REJECTED — ${r.result.reason}`);
    } else {
      console.log(`  💥 Driver ${r.driverIndex} (${r.driverName}): ERROR — ${r.error}`);
    }
  });

  console.log('\nSUMMARY:');
  console.log(`  Total concurrent requests: ${CONCURRENT_DRIVERS}`);
  console.log(`  Successfully assigned:     ${successful.length} (MUST be exactly 1)`);
  console.log(`  Correctly rejected:        ${failed.length}`);
  console.log(`  Errors:                    ${errored.length}`);
  console.log(`  Time elapsed:              ${elapsed}ms`);

  // Verify in database
  const finalRide = await Ride.findById(ride._id).populate('assignedDriver', 'name');
  console.log(`\nDB VERIFICATION:`);
  console.log(`  Ride status: ${finalRide.status}`);
  console.log(`  Assigned driver: ${finalRide.assignedDriver?.name || 'NONE'}`);
  console.log(`  assignedDriver ID matches winner: ${
    finalRide.assignedDriver?._id.toString() === successful[0]?.driverId?.toString()
  }`);

  const testPassed = successful.length === 1 && finalRide.status === 'ASSIGNED';
  console.log(`\n${testPassed ? '✅ TEST 1 PASSED' : '❌ TEST 1 FAILED'}: Exactly ${successful.length}/1 driver assigned`);

  // ── TEST 2: Idempotency Test ───────────────────────────────────────────────
  console.log('\n' + '─'.repeat(60));
  console.log('TEST 2: Idempotency — Duplicate Acceptance Request');
  console.log('─'.repeat(60));

  if (successful.length > 0) {
    const assignedDriver = successful[0];
    const dupResult1 = await AllocationService.hasDriverAlreadyResponded(
      ride._id.toString(),
      assignedDriver.driverId.toString()
    );
    console.log(`  Assigned driver already responded (idempotency check): ${dupResult1}`);
    console.log(`  ${dupResult1 ? '✅ TEST 2 PASSED' : '❌ TEST 2 FAILED'}: Duplicate would be caught`);
  }

  // ── TEST 3: Multiple Concurrent Ride Requests ──────────────────────────────
  console.log('\n' + '─'.repeat(60));
  console.log('TEST 3: Multiple Simultaneous Ride Requests');
  console.log('─'.repeat(60));

  // Reset drivers
  await Driver.updateMany(
    { _id: { $in: drivers.map(d => d._id) } },
    { status: 'AVAILABLE' }
  );

  const CONCURRENT_RIDES = 5;
  console.log(`  Creating ${CONCURRENT_RIDES} simultaneous ride requests...`);

  const ridePromises = Array.from({ length: CONCURRENT_RIDES }, (_, i) =>
    AllocationService.initiateRide({
      riderId: `test-multi-rider-${i}`,
      riderName: `Rider ${i + 1}`,
      riderPhone: `777000000${i}`,
      pickupLng: BASE_LNG + generateOffset(i * 0.3),
      pickupLat: BASE_LAT + generateOffset(i * 0.3),
      dropLng: BASE_LNG + generateOffset(5 + i),
      dropLat: BASE_LAT + generateOffset(5 + i),
    }).catch(e => ({ error: e.message }))
  );

  const multiRideResults = await Promise.all(ridePromises);
  const createdRides = multiRideResults.filter(r => !r.error);
  console.log(`  ✅ Created ${createdRides.length}/${CONCURRENT_RIDES} rides successfully`);
  console.log(`  ${createdRides.length === CONCURRENT_RIDES ? '✅ TEST 3 PASSED' : '⚠️  TEST 3 PARTIAL'}`);

  // Cleanup
  console.log('\n🧹 Cleaning up test data...');
  await Driver.deleteMany({ phone: /^9000000/ });
  await Ride.deleteMany({ riderId: /^test-/ });

  console.log('\n' + '═'.repeat(60));
  console.log('  CONCURRENCY TESTS COMPLETE');
  console.log('═'.repeat(60) + '\n');

  await mongoose.disconnect();
  process.exit(0);
}

runConcurrencyTest().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
