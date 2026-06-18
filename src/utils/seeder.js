require('dotenv').config();
const mongoose = require('mongoose');
const Driver = require('../models/Driver');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/driver_allocation';

// Sample drivers around a central location (e.g., Bengaluru city center)
// Base location: 12.9716° N, 77.5946° E (Bengaluru)
const BASE_LAT = 12.9716;
const BASE_LNG = 77.5946;

const generateOffset = (km) => km / 111; // ~1 degree = 111 km

const sampleDrivers = [
  { name: 'Rajesh Kumar',    phone: '9876543201', vehicleNumber: 'KA01AB1234', vehicleType: 'sedan', lat: BASE_LAT + generateOffset(0.5),  lng: BASE_LNG + generateOffset(0.3) },
  { name: 'Suresh Patel',    phone: '9876543202', vehicleNumber: 'KA01CD5678', vehicleType: 'sedan', lat: BASE_LAT + generateOffset(1.2),  lng: BASE_LNG - generateOffset(0.8) },
  { name: 'Amit Singh',      phone: '9876543203', vehicleNumber: 'KA02EF9012', vehicleType: 'suv',   lat: BASE_LAT - generateOffset(0.8),  lng: BASE_LNG + generateOffset(1.1) },
  { name: 'Vikram Sharma',   phone: '9876543204', vehicleNumber: 'KA03GH3456', vehicleType: 'auto',  lat: BASE_LAT + generateOffset(0.2),  lng: BASE_LNG - generateOffset(0.5) },
  { name: 'Priya Nair',      phone: '9876543205', vehicleNumber: 'KA04IJ7890', vehicleType: 'bike',  lat: BASE_LAT - generateOffset(0.3),  lng: BASE_LNG + generateOffset(0.7) },
  { name: 'Karthik Reddy',   phone: '9876543206', vehicleNumber: 'KA05KL2345', vehicleType: 'sedan', lat: BASE_LAT + generateOffset(2.1),  lng: BASE_LNG + generateOffset(1.5) },
  { name: 'Mohan Das',       phone: '9876543207', vehicleNumber: 'KA06MN6789', vehicleType: 'suv',   lat: BASE_LAT - generateOffset(1.5),  lng: BASE_LNG - generateOffset(1.2) },
  { name: 'Anand Krishnan',  phone: '9876543208', vehicleNumber: 'KA07OP0123', vehicleType: 'sedan', lat: BASE_LAT + generateOffset(0.9),  lng: BASE_LNG + generateOffset(2.0) },
  { name: 'Deepak Verma',    phone: '9876543209', vehicleNumber: 'KA08QR4567', vehicleType: 'auto',  lat: BASE_LAT - generateOffset(0.6),  lng: BASE_LNG - generateOffset(0.3) },
  { name: 'Ravi Shankar',    phone: '9876543210', vehicleNumber: 'KA09ST8901', vehicleType: 'bike',  lat: BASE_LAT + generateOffset(0.4),  lng: BASE_LNG - generateOffset(1.8) },
  { name: 'Manoj Tiwari',    phone: '9876543211', vehicleNumber: 'KA10UV2345', vehicleType: 'sedan', lat: BASE_LAT + generateOffset(3.0),  lng: BASE_LNG + generateOffset(0.5) },
  { name: 'Sanjay Gupta',    phone: '9876543212', vehicleNumber: 'KA11WX6789', vehicleType: 'suv',   lat: BASE_LAT - generateOffset(2.2),  lng: BASE_LNG + generateOffset(2.5) },
  { name: 'Naveen Kumar',    phone: '9876543213', vehicleNumber: 'KA12YZ0123', vehicleType: 'sedan', lat: BASE_LAT + generateOffset(1.8),  lng: BASE_LNG - generateOffset(2.1) },
  { name: 'Arun Pillai',     phone: '9876543214', vehicleNumber: 'KA13AB4567', vehicleType: 'auto',  lat: BASE_LAT - generateOffset(0.1),  lng: BASE_LNG + generateOffset(0.9) },
  { name: 'Ganesh Rao',      phone: '9876543215', vehicleNumber: 'KA14CD8901', vehicleType: 'bike',  lat: BASE_LAT + generateOffset(0.7),  lng: BASE_LNG + generateOffset(0.2) },
];

async function seed() {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log('✅ Connected to MongoDB');

    // Clear existing drivers
    await Driver.deleteMany({});
    console.log('🗑️  Cleared existing drivers');

    // Insert sample drivers
    const drivers = await Driver.insertMany(
      sampleDrivers.map(d => ({
        name: d.name,
        phone: d.phone,
        vehicleNumber: d.vehicleNumber,
        vehicleType: d.vehicleType,
        status: 'AVAILABLE',
        location: {
          type: 'Point',
          coordinates: [d.lng, d.lat]
        },
        rating: (Math.random() * 1.5 + 3.5).toFixed(1) * 1
      }))
    );

    console.log(`✅ Seeded ${drivers.length} drivers`);
    console.log('\nDriver IDs (for testing):');
    drivers.forEach(d => console.log(`  ${d.name}: ${d._id}`));
    console.log('\nBase location (use for pickup):');
    console.log(`  lat: ${BASE_LAT}, lng: ${BASE_LNG}  (Bengaluru city center)`);

  } catch (err) {
    console.error('❌ Seeding failed:', err.message);
  } finally {
    await mongoose.disconnect();
    process.exit(0);
  }
}

seed();
