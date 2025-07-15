const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

const Product = sequelize.define("Product", {
  name: { type: DataTypes.STRING, allowNull: false },
  brand: { type: DataTypes.STRING, allowNull: false },
  model: { type: DataTypes.STRING },
  description: { type: DataTypes.TEXT },
  distributor: { type: DataTypes.STRING },
  status: { type: DataTypes.BOOLEAN, defaultValue: false },
  price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  discount: { type: DataTypes.DECIMAL(10, 2), defaultValue: 0.0 },
  type: { type: DataTypes.INTEGER }, // Ej: 1 = laptop, 2 = monitor, etc.
  stock: { type: DataTypes.INTEGER, defaultValue: 0 },
  sku: { type: DataTypes.STRING, unique: false },
  warranty: { type: DataTypes.INTEGER }, // En meses
  imgUrls: {
    type: DataTypes.ARRAY(DataTypes.TEXT), // ✅ Soporte para múltiples URLs
    allowNull: false,
    defaultValue: [],
  },
});

module.exports = Product;
