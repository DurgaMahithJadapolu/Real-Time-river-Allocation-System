const mongoose = require('mongoose');
const logger = require('../src/utils/logger');



const connectDB = async () => {
  try {
    const conn = await mongoose.connect(
      process.env.MONGODB_URI ||
        "mongodb+srv://Mahithkumar:Mahith123@atlascluster.ppyvcyo.mongodb.net/Backend_task?retryWrites=true&w=majority&appName=AtlasCluster",
      {
        serverSelectionTimeoutMS: 5000,
      }
    );

    logger.info(`MongoDB Connected: ${conn.connection.host}`);

    mongoose.connection.on("error", (err) => {
      logger.error(`MongoDB connection error: ${err}`);
    });

    mongoose.connection.on("disconnected", () => {
      logger.warn("MongoDB disconnected. Attempting to reconnect...");
    });

    mongoose.connection.on("reconnected", () => {
      logger.info("MongoDB reconnected");
    });
  } catch (error) {
    logger.error(`MongoDB connection failed: ${error.message}`);
    process.exit(1);
  }
};



module.exports = connectDB;
