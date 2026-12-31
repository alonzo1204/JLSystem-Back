const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Existe solo si está aceptado que el DNI pertenece a la cuenta. Sin esta fila
// el cliente ve únicamente las compras hechas con su correo.
module.exports = sequelize.define(
  "ClientDniVerification",
  {
    clientId: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: false,
      references: { model: "Clients", key: "id" },
      onDelete: "CASCADE",
    },
    dni: { type: DataTypes.STRING(15), allowNull: false },
    // ADMIN: aprobado por una persona. LEGACY: cuenta anterior a esta regla
    source: { type: DataTypes.STRING(10), allowNull: false },
    adminId: { type: DataTypes.INTEGER, allowNull: true },
  },
  { tableName: "ClientDniVerifications" }
);
