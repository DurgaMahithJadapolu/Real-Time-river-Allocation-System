# Real-Time Driver Allocation System

A production-grade ride-hailing backend built with **Node.js**, **Express.js**, and **MongoDB** — with zero Redis dependency.

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                    Ride Allocation Flow                         │
│                                                                 │
│  Rider ──► POST /rides ──► AllocationService                    │
│                                    │                           │
│                          ┌─────────▼─────────┐                 │
│                          │  MongoDB $near GEO │                 │
│                          │  (2dsphere index)  │                 │
│                          └─────────┬──────────┘                │
│                                    │ Top N drivers              │
│                          ┌─────────▼──────────────┐            │
│                          │   Notify Drivers        │            │
│                          │   (Simulated via API)   │            │
│                          └─────────┬──────────────┘            │
│                                    │                            │
│              ┌─────────────────────┤                            │
│              │ Multiple drivers    │ accept simultaneously      │
│              ▼           ▼         ▼                            │
│        Driver A    Driver B   Driver C                         │
│              │           │         │                            │
│              └─────┬─────┘─────────┘                           │
│                    │  POST /rides/:id/accept (concurrent)        │
│                    ▼                                            │
│         ┌──────────────────────┐                                │
│         │  LAYER 1: Dist. Lock │ ← MongoDB atomic findAndUpdate │
│         │  (Only 1 acquires)   │   (equivalent to Redis SETNX) │
│         └──────────┬───────────┘                                │
│                    │                                            │
│         ┌──────────▼───────────┐                                │
│         │  LAYER 2: CAS Update │ ← findOneAndUpdate with       │
│         │  {assignedDriver:null│   filter check (safety net)   │
│         │   status:SEARCHING}  │                                │
│         └──────────┬───────────┘                                │
│                    │                                            │
│              ✅ EXACTLY ONE DRIVER ASSIGNED                      │
└─────────────────────────────────────────────────────────────────┘
```

---

## Concurrency Strategy (No Redis)

### Why No Redis?
The assignment implements **MongoDB-native concurrency control** that provides equivalent guarantees to Redis:

| Redis Approach | Our MongoDB Approach | Guarantee |
|---------------|---------------------|-----------|
| `SETNX lockKey driverId` | `findOneAndUpdate({ lockKey }, { $set: { lockOwner } }, { upsert: true })` + duplicate key catch | Atomic "set if not exists" |
| `EXPIRE lockKey 10` | TTL index on `expiresAt` field | Auto-expiry of stale locks |
| Lua Script (atomic check+set) | `findOneAndUpdate({ _id, assignedDriver: null, status: SEARCHING }, { $set: { assignedDriver } })` | Check-and-set atomicity |

### Two-Layer Defense Against Race Conditions

```
Driver A ──────────────────────────────────────► acquireLock("ride:123") ──► SUCCESS → proceed
Driver B ────────────────────────────────────► acquireLock("ride:123") ──► FAIL (11000 duplicate) → rejected
Driver C ──────────────────────────────────► acquireLock("ride:123") ──► FAIL → rejected

[Only Driver A continues]
Driver A ──► findOneAndUpdate({ assignedDriver: null }) ──► ASSIGNED ✅
```

If Lock fails (edge case), CAS catches it:
```
Driver A ──► Lock acquired ──► findOneAndUpdate({ assignedDriver: null }) ──► SETS assignedDriver=A
Driver B ──► Lock acquired ──► findOneAndUpdate({ assignedDriver: null }) ──► null (already set) ──► REJECTED
```

---

## Ride State Machine

```
              ┌──────────────┐
              │  REQUESTED   │  ← Initial state on POST /rides
              └──────┬───────┘
                     │ Drivers found
              ┌──────▼───────┐
              │  SEARCHING   │  ← Notifying drivers, timer running
              └──────┬───────┘
              ├──────────────── All rejected / Timeout ──► Retry ──┐
              │                                                     │
              │ Driver accepts                              (loops back to SEARCHING)
              ▼                                                     │
       ┌─────────────┐                                   ┌─────────▼──────────┐
       │  ASSIGNED   │                                   │  TIMEOUT (final)   │
       └─────────────┘                                   └────────────────────┘
             │
       ┌─────▼──────┐   ┌────────────┐
       │  COMPLETED │   │ CANCELLED  │
       └────────────┘   └────────────┘
```

---

## Setup & Installation

### Prerequisites
- Node.js 18+
- MongoDB 6.0+ (running locally or MongoDB Atlas)

### Installation

```bash
# Clone / unzip the project
cd driver-allocation

# Install dependencies
npm install

# Configure environment
cp .env.example .env
# Edit .env with your MongoDB URI

# Create MongoDB indexes (happens automatically on first start)
npm start

# Seed sample drivers (optional but recommended)
npm run seed

# Run concurrency test
npm run test:concurrency
```

### Environment Variables

```env
PORT=3000
MONGODB_URI=mongodb://localhost:27017/driver_allocation

DRIVER_SEARCH_RADIUS_KM=5      # Initial search radius
MAX_DRIVERS_TO_NOTIFY=5        # Drivers notified per round
ACCEPTANCE_TIMEOUT_MS=30000    # 30s acceptance window
MAX_RETRY_ATTEMPTS=3           # Retry rounds before TIMEOUT
```

---

## API Reference

### Request a Ride

```http
POST /api/rides
Content-Type: application/json

{
  "riderId": "user_123",
  "riderName": "Arjun Kumar",
  "riderPhone": "9999888877",
  "pickupLng": 77.5946,
  "pickupLat": 12.9716,
  "pickupAddress": "MG Road, Bengaluru",
  "dropLng": 77.6101,
  "dropLat": 12.9352,
  "dropAddress": "Koramangala, Bengaluru",
  "vehicleType": "sedan"
}
```

**Response:**
```json
{
  "message": "Ride requested. Searching for nearby drivers...",
  "rideId": "64f3a1b2c3d4e5f678901234",
  "status": "SEARCHING",
  "estimatedFare": 187,
  "estimatedDistanceKm": "8.17"
}
```

---

### Driver Accepts Ride (Concurrency Test Endpoint)

```http
POST /api/rides/:rideId/accept
Content-Type: application/json

{ "driverId": "64f3a1b2c3d4e5f678901235" }
```

**Success (first driver):**
```json
{
  "message": "Ride successfully assigned",
  "rideId": "...",
  "driver": { "name": "Rajesh Kumar", "phone": "9876543201", "vehicleType": "sedan" }
}
```

**Failure (concurrent driver, too late):**
```json
{
  "message": "Another driver was assigned this ride first",
  "reason": "RIDE_ALREADY_ASSIGNED"
}
```

**Idempotent duplicate:**
```json
{
  "message": "You have already been assigned this ride (idempotent response)",
  "alreadyProcessed": true,
  "assigned": true
}
```

---

### Get Ride Status

```http
GET /api/rides/:rideId
```

```json
{
  "_id": "...",
  "status": "ASSIGNED",
  "assignedDriver": {
    "name": "Rajesh Kumar",
    "phone": "9876543201",
    "vehicleType": "sedan",
    "rating": 4.7
  },
  "notifiedDrivers": [
    { "driverId": { "name": "Rajesh Kumar" }, "response": "ACCEPTED" },
    { "driverId": { "name": "Suresh Patel" }, "response": "REJECTED" }
  ],
  "retryAttempt": 0,
  "estimatedFare": 187
}
```

---

### Update Driver Location

```http
PATCH /api/drivers/:driverId/location
Content-Type: application/json

{ "lng": 77.5946, "lat": 12.9716 }
```

---

### Find Nearby Drivers

```http
GET /api/drivers/nearby?lng=77.5946&lat=12.9716&radius=5
```

---

## Key Design Decisions

### 1. Geo Search — MongoDB $near instead of Redis GEO
MongoDB's `2dsphere` index and `$near` operator provide equivalent proximity search to Redis GEO commands. The `findNearbyAvailable` static method on the Driver model performs:
- Geo filtering (radius-based)
- Status filtering (AVAILABLE only)
- Exclusion of previously searched drivers
- Distance-sorted results via Haversine formula

### 2. Distributed Lock — MongoDB instead of Redis SETNX
`DistributedLockService` uses `findOneAndUpdate` with `upsert: true` + duplicate key error (`11000`) detection. This is atomically equivalent to Redis `SETNX`. A TTL index auto-expires stale locks (handles crash recovery).

### 3. Atomic Assignment — CAS Pattern
The `findOneAndUpdate({ assignedDriver: null, status: SEARCHING })` is the "Check-And-Set" pattern — equivalent to Redis Lua scripting. MongoDB WiredTiger storage engine processes document-level writes serially, making this an atomic operation.

### 4. Idempotency
Before processing any acceptance, we check if the driver has already responded (`hasDriverAlreadyResponded`). Duplicate requests return the same result without side effects.

### 5. Retry Logic
- Timer set per search round (`setAcceptanceTimer`)  
- On timeout: mark pending drivers as TIMEOUT, add to excluded list, expand radius, retry
- Early retry if all drivers explicitly reject before timeout
- Max retry rounds configurable via `MAX_RETRY_ATTEMPTS`

---

## Concurrency Test Output (Expected)

```
══════════════════════════════════════════════════════════════
  CONCURRENCY TEST: Real-Time Driver Allocation System
══════════════════════════════════════════════════════════════

TEST 1: Simultaneous Acceptance by Multiple Drivers
────────────────────────────────────────────────────────────
✅ Created 8 test drivers near pickup location
✅ Ride created: 64f3a1...

⚡ Simulating 8 drivers ALL accepting simultaneously...

RESULTS:
────────────────────────────────────────────────────────────
  ✅ Driver 3 (Test Driver 3): ASSIGNED
  ❌ Driver 1 (Test Driver 1): REJECTED — RIDE_ALREADY_ASSIGNED
  ❌ Driver 2 (Test Driver 2): REJECTED — RIDE_ALREADY_ASSIGNED
  ❌ Driver 4 (Test Driver 4): REJECTED — RIDE_ALREADY_ASSIGNED
  ❌ Driver 5 (Test Driver 5): REJECTED — RIDE_ALREADY_ASSIGNED
  ❌ Driver 6 (Test Driver 6): REJECTED — RIDE_ALREADY_ASSIGNED
  ❌ Driver 7 (Test Driver 7): REJECTED — RIDE_ALREADY_ASSIGNED
  ❌ Driver 8 (Test Driver 8): REJECTED — RIDE_ALREADY_ASSIGNED

SUMMARY:
  Total concurrent requests: 8
  Successfully assigned:     1 (MUST be exactly 1)  ✅
  Correctly rejected:        7
  Time elapsed:              ~180ms

✅ TEST 1 PASSED: Exactly 1/1 driver assigned
```
