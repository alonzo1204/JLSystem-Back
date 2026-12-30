const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Modalidad explícita del evento. Sin fila, el evento conserva su
// comportamiento de siempre: qrEnabled no significa "solo QR".
module.exports = sequelize.define(
  "EventModality",
  {
    eventId: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: false,
    },
    qrOnly: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    changedByAdminId: { type: DataTypes.INTEGER, allowNull: true },
  },
  { tableName: "EventModalities" }
);
