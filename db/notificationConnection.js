require("dotenv").config();

const { Sequelize } = require("sequelize");

const notificationSequelize = new Sequelize(
    process.env.NOTIFICATION_DB_NAME,
    process.env.NOTIFICATION_DB_USER,
    process.env.NOTIFICATION_DB_PASSWORD,
    {
        host: process.env.NOTIFICATION_DB_HOST,
        port: process.env.NOTIFICATION_DB_PORT,
        dialect: "postgres",
        logging: false,
    }
);

module.exports = notificationSequelize;