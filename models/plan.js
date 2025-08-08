const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

const Plan = sequelize.define("Plan", {
  code: { type: DataTypes.STRING, allowNull: false, unique: true }, // MONTHLY, WEEKLY, ...
  name: { type: DataTypes.STRING, allowNull: false },               // Mensual, Semanal, ...
  interval: {
    type: DataTypes.ENUM("week","month","quarter","semester","year"),
    allowNull: false
  },
  intervalCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  price: { type: DataTypes.DECIMAL(10,2), allowNull: false, defaultValue: 0 },
  currency: { type: DataTypes.STRING(3), allowNull: false, defaultValue: "PEN" },
  isActive: { type: DataTypes.BOOLEAN, defaultValue: true },
}, { timestamps: true });

module.exports = Plan;
