const { DataTypes, Model } = require("sequelize");
const sequelize = require("../db/connection");

class Event extends Model { }

Event.init(
  {
    eventCode: {
      type: DataTypes.STRING(20),
      unique: true,
      allowNull: false,
      defaultValue: () =>
        "EVT-" + Math.random().toString(36).slice(2, 8).toUpperCase(),
    },
    name: { type: DataTypes.STRING, allowNull: false },
    startDate: { type: DataTypes.DATEONLY, allowNull: false },
    endDate: { type: DataTypes.DATEONLY, allowNull: false },
    price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
    ticketCount: { type: DataTypes.INTEGER, allowNull: false },
    description: DataTypes.TEXT,
    ticketsPerSlot: { type: DataTypes.INTEGER, allowNull: false },
    imageUrl: DataTypes.STRING,
    status: { type: DataTypes.BOOLEAN, defaultValue: false },
    ticketsGenerated: { type: DataTypes.BOOLEAN, defaultValue: false },
    accessType: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "public",
    },
    autoEnrollAnchor: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "event_start",
    },
    qrEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    sequelize,
    modelName: "Event",
    tableName: "Events",
    timestamps: true,
  }
);

module.exports = Event;
