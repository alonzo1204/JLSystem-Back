const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

const EmailVerification = sequelize.define("EmailVerification", {
  email: { type: DataTypes.STRING, allowNull: false },
  token: { type: DataTypes.STRING, allowNull: false },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
});

module.exports = EmailVerification;
