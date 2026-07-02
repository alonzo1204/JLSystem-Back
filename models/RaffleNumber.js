const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");
const User = require("./user");
const Event = require("./event");

const RaffleNumber = sequelize.define("RaffleNumber", {
  number: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  code: {
    type: DataTypes.STRING(6),
    allowNull: false,
  },
  dni: {
    type: DataTypes.STRING(12),
    allowNull: false,
  },
  name: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  email: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  ticketIndex: {
    type: DataTypes.INTEGER,
    allowNull: true, // útil si quieres saber de qué ticket vino
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: "Users",
      key: "id",
    },
  },
  eventId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: "Events",
      key: "id",
    },
  },
});

// Relaciones
RaffleNumber.belongsTo(User, { foreignKey: "userId", as: "user" });
RaffleNumber.belongsTo(Event, { foreignKey: "eventId", as: "event" });

User.hasMany(RaffleNumber, { foreignKey: "userId", as: "raffleNumbers" });
Event.hasMany(RaffleNumber, { foreignKey: "eventId", as: "raffleNumbers" });

module.exports = RaffleNumber;