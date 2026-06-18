/**
 * Geo Utilities
 * Provides haversine distance calculations and coordinate validation.
 * Used as the alternative to Redis GEO commands.
 */

/**
 * Calculate distance between two geo points using Haversine formula.
 * @param {number} lat1 - Latitude of point 1
 * @param {number} lon1 - Longitude of point 1
 * @param {number} lat2 - Latitude of point 2
 * @param {number} lon2 - Longitude of point 2
 * @returns {number} Distance in kilometers
 */
const haversineDistance = (lat1, lon1, lat2, lon2) => {
  const R = 6371; // Earth's radius in km
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
    Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

const toRad = (deg) => (deg * Math.PI) / 180;

/**
 * Estimate fare based on distance
 */
const estimateFare = (distanceKm, vehicleType = 'sedan') => {
  const baseFare = { bike: 15, auto: 25, sedan: 40, suv: 60 };
  const perKm = { bike: 8, auto: 12, sedan: 18, suv: 25 };
  const base = baseFare[vehicleType] || 40;
  const rate = perKm[vehicleType] || 18;
  return Math.round(base + distanceKm * rate);
};

/**
 * Validate coordinates
 */
const validateCoordinates = (longitude, latitude) => {
  return (
    typeof longitude === 'number' &&
    typeof latitude === 'number' &&
    longitude >= -180 && longitude <= 180 &&
    latitude >= -90 && latitude <= 90
  );
};

/**
 * Sort drivers by distance from a pickup point
 */
const sortDriversByDistance = (drivers, pickupLng, pickupLat) => {
  return drivers
    .map(driver => {
      const [dLng, dLat] = driver.location.coordinates;
      const distance = haversineDistance(pickupLat, pickupLng, dLat, dLng);
      return { ...driver.toObject ? driver.toObject() : driver, distanceKm: distance };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);
};

module.exports = {
  haversineDistance,
  estimateFare,
  validateCoordinates,
  sortDriversByDistance
};
