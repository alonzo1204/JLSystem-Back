const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Prueba de cada compromiso de veracidad aceptado. Solo se agrega, no se edita.
// Sin llaves foráneas a propósito: debe quedar aunque se borre la cuenta o el anuncio.
const VehicleSellerDeclaration = sequelize.define(
  "VehicleSellerDeclaration",
  {
    submissionId: { type: DataTypes.INTEGER, allowNull: false },
    revision: { type: DataTypes.INTEGER, allowNull: false },
    clientId: { type: DataTypes.INTEGER, allowNull: false },
    clientDocument: { type: DataTypes.STRING(20) },
    clientName: { type: DataTypes.STRING(200) },
    version: { type: DataTypes.STRING(20), allowNull: false },
    text: { type: DataTypes.TEXT, allowNull: false },
    // El anuncio tal como se envió: las correcciones posteriores no lo cambian
    listing: { type: DataTypes.JSONB, allowNull: false },
    ip: { type: DataTypes.STRING(64) },
    userAgent: { type: DataTypes.STRING(300) },
  },
  {
    tableName: "VehicleSellerDeclarations",
    updatedAt: false,
    indexes: [
      { name: "ux_vehicle_seller_declarations", unique: true, fields: ["submissionId", "revision"] },
    ],
  }
);

module.exports = VehicleSellerDeclaration;
