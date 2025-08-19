// YYYYMMDDHHmmss-add-autoenroll-columns-to-users.js
"use strict";

const TABLE = { tableName: "Users", schema: "public" };

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn(TABLE, "isFromSubscription", {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });

    await queryInterface.addColumn(TABLE, "subIdSnapshot", {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    await queryInterface.addColumn(TABLE, "autoNote", {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn(TABLE, "autoNote");
    await queryInterface.removeColumn(TABLE, "subIdSnapshot");
    await queryInterface.removeColumn(TABLE, "isFromSubscription");
  },
};
