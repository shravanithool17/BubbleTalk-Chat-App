import mongoose from "mongoose";

const connectDB = async () => {
    try {
        const options = process.env.MONGODB_DB_NAME
            ? { dbName: process.env.MONGODB_DB_NAME }
            : {};
        await mongoose.connect(process.env.MONGODB_URI, options);
        console.log(`Mongodb Connected: ${mongoose.connection.host}`);
    } catch (error) {
        console.error("Error connecting to MongoDB:", error);
        throw error;
    }
};

export default connectDB;
