const { DataTypes, Model } = require("sequelize");
const sequelize = require("../db/connection");

class Event extends Model {
  static associate(models) {
    Event.hasMany(models.EntryPass, {
      as: "entryPasses",
      foreignKey: "eventId",
      sourceKey: "id",
    });
  }
}

Event.init(
  {
    eventCode: {
      type: DataTypes.STRING(20),
      unique: true,
      allowNull: false,
      defaultValue: () =>
        "EVT-" + Math.random().toString(36).slice(2, 8).toUpperCase(),
    },

    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },

    startDate: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },

    endDate: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },

    price: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
    },

    ticketCount: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },

    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },

    ticketsPerSlot: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },

    imageUrl: {
      type: DataTypes.STRING,
      allowNull: true,
    },

    status: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },

    ticketsGenerated: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },

    raffleMode: {
      type: DataTypes.ENUM("LEGACY", "INCREMENTAL_POOL"),
      allowNull: false,
      defaultValue: "LEGACY",
    },

    raffleStatus: {
      type: DataTypes.ENUM(
        "NOT_STARTED",
        "ACTIVE",
        "FINALIZED",
        "DRAWN"
      ),
      allowNull: false,
      defaultValue: "NOT_STARTED",
    },

    raffleBlockSize: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 2000,
      validate: {
        min: 1,
      },
    },

    raffleCurrentCapacity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
      validate: {
        min: 0,
      },
    },

    raffleMaxSuggested: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 8000,
      validate: {
        min: 1,
      },
    },

    raffleManualExpansion: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },

    accessType: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "public",
      validate: {
        isIn: [["public", "subs_and_public", "subs_only"]],
      },
    },

    autoEnrollAnchor: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "event_start",
      validate: {
        isIn: [["event_start", "now"]],
      },
    },

    qrEnabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },

    autoTicketAssignment: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
  },
  {
    sequelize,
    modelName: "Event",
    tableName: "Events",
    underscored: false,
    timestamps: true,
  }
);

module.exports = Event;