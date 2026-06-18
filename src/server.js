require('dotenv').config();
require('express-async-errors');

const express = require('express');
const connectDB = require('../config/database');
const routes = require('./routes');
const { errorHandler, notFound } = require('./middleware/errorHandler');
const logger = require('./utils/logger');
const fs = require('fs');

// Ensure logs directory exists
if (!fs.existsSync('logs')) fs.mkdirSync('logs');

const app = express();
const PORT = process.env.PORT || 3000;

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Request logger
app.use((req, res, next) => {
  logger.info(`${req.method} ${req.path}`);
  next();
});

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  const mongoose = require('mongoose');
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    uptime: process.uptime()
  });
});

// ─── API Info ─────────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.json({
    name: 'Real-Time Driver Allocation System',
    version: '1.0.0',
    description: 'Ride-hailing platform with concurrency-safe driver allocation',
    concurrencyMechanism: 'MongoDB Distributed Lock + Atomic CAS (Check-And-Set)',
    endpoints: {
      rides: {
        'POST /api/rides':                   'Request a ride',
        'GET /api/rides':                    'List rides',
        'GET /api/rides/:rideId':            'Get ride status',
        'POST /api/rides/:rideId/accept':    'Driver accepts ride',
        'POST /api/rides/:rideId/reject':    'Driver rejects ride',
        'DELETE /api/rides/:rideId':         'Cancel ride',
      },
      drivers: {
        'POST /api/drivers':                      'Register driver',
        'GET /api/drivers':                       'List drivers',
        'GET /api/drivers/nearby':                'Find nearby drivers',
        'GET /api/drivers/:driverId':             'Get driver',
        'PATCH /api/drivers/:driverId/location':  'Update location',
        'PATCH /api/drivers/:driverId/status':    'Update status',
      }
    }
  });
});

// ─── API Routes ───────────────────────────────────────────────────────────────
app.use('/api', routes);

// ─── Error Handling ───────────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ─── Start Server ─────────────────────────────────────────────────────────────
const start = async () => {
  await connectDB();
  app.listen(PORT, () => {
    logger.info(`🚀 Server running on http://localhost:${PORT}`);
    logger.info(`📋 API docs: http://localhost:${PORT}/`);
    logger.info(`🔒 Concurrency: MongoDB Distributed Lock + Atomic CAS`);
    logger.info(`⚙️  Config: Timeout=${process.env.ACCEPTANCE_TIMEOUT_MS || 30000}ms | MaxDrivers=${process.env.MAX_DRIVERS_TO_NOTIFY || 5} | MaxRetries=${process.env.MAX_RETRY_ATTEMPTS || 3}`);
  });
};

start();

module.exports = app;
