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

    // ======================================
    // Subscription Purchase Snapshot
    // ======================================

    // ¿Tenía una suscripción vigente EXACTAMENTE
    // cuando se registró esta compra?
    hadActiveSubscriptionAtPurchase: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },

    // ID histórico de la suscripción que tenía
    // cuando realizó la compra.
    subscriptionIdAtPurchase: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },

    // Momento exacto en que se verificó la suscripción.
    subscriptionCheckedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },

    // Snapshot histórico.
    // Aunque luego cambie/cancele/elimine la suscripción,
    // conservamos cómo estaba en ese momento.
    subscriptionSnapshot: {
      type: DataTypes.JSONB,
      allowNull: true,
    },

    // Indica que esta fila NO es una compra,
    // sino el bonus 1x adicional por suscripción.
    isSubscriptionBonus: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },

    // Compra original que generó este bonus.
    //
    // Ej:
    // compra #100
    // bonus  #101 -> subscriptionBonusOfUserId = 100
    subscriptionBonusOfUserId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    subscriptionBenefitMode: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "AUTO",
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

      // Sistema anterior de auto-enrolamiento
      {
        name: "ux_users_eventId_subIdSnapshot",
        fields: ["eventId", "subIdSnapshot"],
        unique: true,
      },

      // Cada compra solo puede generar UN bonus
      {
        name: "ux_users_subscriptionBonusOfUserId",
        fields: ["subscriptionBonusOfUserId"],
        unique: true,
      },

      // Para consultar rápidamente qué compras
      // utilizaron determinada suscripción
      {
        name: "ix_users_subscriptionIdAtPurchase",
        fields: ["subscriptionIdAtPurchase"],
        unique: false,
      },
    ],
  }
);

User.belongsTo(Event, { foreignKey: "eventId", as: "event" });
Event.hasMany(User, { foreignKey: "eventId", as: "users" });

module.exports = User;
