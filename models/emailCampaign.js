const { DataTypes } = require("sequelize");
const sequelize = require("../db/connection");

// Cola de una campaña de correos. Vive en la base para que un reinicio del
// servidor la continúe donde quedó.
const EmailCampaign = sequelize.define("EmailCampaign", {
  eventId: { type: DataTypes.INTEGER, allowNull: false },
  eventName: { type: DataTypes.STRING, allowNull: false },
  // RUNNING | FINISHED | CANCELLED
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "RUNNING" },
  paused: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  // Destinatarios; se vacía al terminar
  queue: { type: DataTypes.JSONB, allowNull: false },
  position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  sent: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  failed: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  // Proceso que la está enviando y su última señal de vida
  ownerToken: { type: DataTypes.UUID, allowNull: false },
  heartbeatAt: { type: DataTypes.DATE, allowNull: false },
});

module.exports = EmailCampaign;
