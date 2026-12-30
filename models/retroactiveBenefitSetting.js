const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Fila única (id = 1): evento actual que admite retroactividad (RN12)
module.exports = sequelize.define(
  "RetroactiveBenefitSetting",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: false,
      validate: { isIn: [[1]] },
    },
    eventId: { type: DataTypes.INTEGER, allowNull: true },
    changedByAdminId: { type: DataTypes.INTEGER, allowNull: true },
    changedAt: { type: DataTypes.DATE, allowNull: false },
  },
  { tableName: "RetroactiveBenefitSettings", timestamps: false }
);
