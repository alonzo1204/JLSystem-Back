const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Cuenta externa (Google o Facebook) con la que un cliente inicia sesión
module.exports = sequelize.define(
  "ClientIdentity",
  {
    clientId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "Clients", key: "id" },
      onDelete: "CASCADE",
    },
    provider: { type: DataTypes.STRING(30), allowNull: false },
    providerUserId: { type: DataTypes.STRING(128), allowNull: false },
  },
  {
    tableName: "ClientIdentities",
    indexes: [
      {
        name: "ux_client_identities_provider_user",
        fields: ["provider", "providerUserId"],
        unique: true,
      },
      {
        name: "ux_client_identities_client_provider",
        fields: ["clientId", "provider"],
        unique: true,
      },
    ],
  }
);
