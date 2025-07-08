const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");
const crypto = require("crypto");
const Event = require("./event");

const User = sequelize.define("User", {
  firstName: { type: DataTypes.STRING, allowNull: false },
  lastName: { type: DataTypes.STRING, allowNull: false },
  dni: { type: DataTypes.STRING(12), allowNull: false, unique: false },
  phone: {
    type: DataTypes.STRING(13),
    allowNull: false,
    validate: { len: [6, 13] },
  },
  location: DataTypes.STRING,
  amountPaid: { type: DataTypes.INTEGER, defaultValue: 0 },
  partialAmountPaid: { type: DataTypes.INTEGER, defaultValue: 0 },
  paymentImage: DataTypes.STRING,
  hasPaid: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  status: { type: DataTypes.BOOLEAN, defaultValue: false },
  ticketsBought: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  code: {
    type: DataTypes.STRING(6),
    unique: false,
    allowNull: false,
    defaultValue: () => crypto.randomBytes(3).toString("hex").toUpperCase(),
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

User.belongsTo(Event, { foreignKey: "eventId", as: "event" });
Event.hasMany(User, { foreignKey: "eventId", as: "users" });

module.exports = User;
