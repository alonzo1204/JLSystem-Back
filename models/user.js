const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");
const crypto = require("crypto");
const Event = require("./event");


const User = sequelize.define(
  "User",
  {
    firstName: { type: DataTypes.STRING, allowNull: false },
    lastName: { type: DataTypes.STRING, allowNull: false },
    email: {
      type: DataTypes.STRING,
      allowNull: true,
      validate: {
        isEmail: true,
      },
    },
    dni: { type: DataTypes.STRING(20), allowNull: false }, // ↑20
    phone: {
      type: DataTypes.STRING(20), // ↑20
      allowNull: false,
      validate: { len: [6, 20] },
    },
    location: DataTypes.STRING,
    amountPaid: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    },
    partialAmountPaid: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0.0,
    },
    paymentImage: DataTypes.STRING,
    hasPaid: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, // auto-enroll lo pondrá a true
    ticketsBought: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    code: {
      type: DataTypes.STRING(6),
      allowNull: false,
      unique: false,
      defaultValue: () => crypto.randomBytes(3).toString("hex").toUpperCase(),
    },
    eventId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "Events", key: "id" },
    },
    isFromSubscription: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    subIdSnapshot: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    autoNote: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    imgQr: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: "",
    },
    statusQr: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: false,
    },

    // ======================================
    // OCR & Payment Validation
    // ======================================

    ocrStatus: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "PENDING",
    },

    validationStatus: {
      type: DataTypes.STRING(30),
      allowNull: false,
      defaultValue: "PENDING",
    },

    paymentNotificationId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    ocrTransaction: {
      type: DataTypes.JSONB,
      allowNull: true,
    },

    ocrError: {
      type: DataTypes.TEXT,
      allowNull: true,
    },

    ocrAttempts: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },

    matchScore: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: true,
    },

    ocrStartedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },

    ocrFinishedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },

    matchedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },

  },
  {
    tableName: "Users",
    indexes: [
      {
        name: "ix_users_eventId_dni",
        fields: ["eventId", "dni"],
        unique: false,
      },
      {
        name: "ux_users_eventId_subIdSnapshot",
        fields: ["eventId", "subIdSnapshot"],
        unique: true,
      },
    ],
  }
);

User.belongsTo(Event, { foreignKey: "eventId", as: "event" });
Event.hasMany(User, { foreignKey: "eventId", as: "users" });

module.exports = User;
