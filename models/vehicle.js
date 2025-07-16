// models/vehicle.js
const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

const Vehicle = sequelize.define("Vehicle", {
  name: { type: DataTypes.STRING, allowNull: false },
  brand: { type: DataTypes.STRING, allowNull: false },
  model: { type: DataTypes.STRING },
  year: { type: DataTypes.INTEGER },
  technicalInspection: { type: DataTypes.BOOLEAN, defaultValue: false },
  soat: { type: DataTypes.BOOLEAN, defaultValue: false },
  mileage: { type: DataTypes.INTEGER },
  lastMaintenance: { type: DataTypes.DATEONLY },
  price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  status: { type: DataTypes.BOOLEAN, defaultValue: true },
  type: { type: DataTypes.STRING }, // Ej: moto, auto, SUV
  district: { type: DataTypes.STRING },
  ownerCount: { type: DataTypes.INTEGER },
  paymentMethod: { type: DataTypes.STRING }, // Ej: "cash", "transfer", etc.
  description: { type: DataTypes.TEXT },
  imgUrls: {
    type: DataTypes.ARRAY(DataTypes.TEXT), // ✅ Soporte para múltiples URLs
    allowNull: false,
    defaultValue: [],
  },
});

module.exports = Vehicle;
