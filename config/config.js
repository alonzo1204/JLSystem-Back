require("dotenv").config();

module.exports = {

  development: {
    username: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    dialect: "postgres"
  },

  notification: {
    username: process.env.NOTIFICATION_DB_USER,
    password: process.env.NOTIFICATION_DB_PASSWORD,
    database: process.env.NOTIFICATION_DB_NAME,
    host: process.env.NOTIFICATION_DB_HOST,
    port: process.env.NOTIFICATION_DB_PORT,
    dialect: "postgres"
  }

};