"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn(
      "Subscriptions",
      "duplicationLimit",
      {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      }
    );

    await queryInterface.addColumn(
      "Subscriptions",
      "duplicationUsed",
      {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      }
    );

    await queryInterface.addColumn(
      "Subscriptions",
      "duplicationLog",
      {
        type: Sequelize.JSONB,
        allowNull: false,
        defaultValue: [],
      }
    );

    await queryInterface.addColumn(
      "Subscriptions",
      "lastDuplicationAt",
      {
        type: Sequelize.DATE,
        allowNull: true,
      }
    );

    await queryInterface.addConstraint("Subscriptions", {
      fields: ["duplicationLimit"],
      type: "check",
      name: "chk_subscriptions_duplication_limit",
      where: {
        duplicationLimit: {
          [Sequelize.Op.between]: [0, 12],
        },
      },
    });

    await queryInterface.addConstraint("Subscriptions", {
      fields: ["duplicationUsed"],
      type: "check",
      name: "chk_subscriptions_duplication_used",
      where: {
        duplicationUsed: {
          [Sequelize.Op.between]: [0, 12],
        },
      },
    });
  },

  async down(queryInterface) {
    await queryInterface.removeConstraint(
      "Subscriptions",
      "chk_subscriptions_duplication_used"
    );

    await queryInterface.removeConstraint(
      "Subscriptions",
      "chk_subscriptions_duplication_limit"
    );

    await queryInterface.removeColumn(
      "Subscriptions",
      "lastDuplicationAt"
    );

    await queryInterface.removeColumn(
      "Subscriptions",
      "duplicationLog"
    );

    await queryInterface.removeColumn(
      "Subscriptions",
      "duplicationUsed"
    );

    await queryInterface.removeColumn(
      "Subscriptions",
      "duplicationLimit"
    );
  },
};