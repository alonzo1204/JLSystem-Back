const { DataTypes } = require('sequelize');
const sequelize = require('../db/connection');

const EntryPass = sequelize.define('EntryPass', {
  eventId:   { type: DataTypes.INTEGER, allowNull: false },
  userId:    { type: DataTypes.INTEGER },
  purchaseId:{ type: DataTypes.INTEGER },
  code:      { type: DataTypes.STRING(80), allowNull: false, unique: true },
  status:    { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'UNUSED' }, // UNUSED|USED|VOID
  usedAt:    { type: DataTypes.DATE },
  usedBy:    { type: DataTypes.INTEGER },
  deviceInfo:{ type: DataTypes.JSONB },
  notes:     { type: DataTypes.TEXT },
  qrUrl:     { type: DataTypes.TEXT },
}, { tableName: 'EntryPasses', timestamps: true });

module.exports = EntryPass;
