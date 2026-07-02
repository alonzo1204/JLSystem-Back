"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn("RaffleNumbers", "email", {
      type: Sequelize.STRING(320),
      allowNull: true,
    });

    // Copiar el email desde Users
    await queryInterface.sequelize.query(`
      UPDATE "RaffleNumbers" r
      SET "email" = u."email"
      FROM "Users" u
      WHERE r."userId" = u."id";
    `);
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn("RaffleNumbers", "email");
  },
};