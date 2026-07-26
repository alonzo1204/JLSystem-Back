"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn(
      "Users",
      "hadActiveSubscriptionAtPurchase",
      {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      }
    );

    await queryInterface.addColumn(
      "Users",
      "subscriptionIdAtPurchase",
      {
        type: Sequelize.BIGINT,
        allowNull: true,
      }
    );

    await queryInterface.addColumn(
      "Users",
      "subscriptionCheckedAt",
      {
        type: Sequelize.DATE,
        allowNull: true,
      }
    );

    await queryInterface.addColumn(
      "Users",
      "subscriptionSnapshot",
      {
        type: Sequelize.JSONB,
        allowNull: true,
      }
    );

    await queryInterface.addColumn(
      "Users",
      "isSubscriptionBonus",
      {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      }
    );

    await queryInterface.addColumn(
      "Users",
      "subscriptionBonusOfUserId",
      {
        type: Sequelize.INTEGER,
        allowNull: true,
      }
    );

    await queryInterface.addIndex(
      "Users",
      ["subscriptionBonusOfUserId"],
      {
        name: "ux_users_subscriptionBonusOfUserId",
        unique: true,
      }
    );

    await queryInterface.addIndex(
      "Users",
      ["subscriptionIdAtPurchase"],
      {
        name: "ix_users_subscriptionIdAtPurchase",
        unique: false,
      }
    );
  },

  async down(queryInterface) {
    await queryInterface.removeIndex(
      "Users",
      "ix_users_subscriptionIdAtPurchase"
    );

    await queryInterface.removeIndex(
      "Users",
      "ux_users_subscriptionBonusOfUserId"
    );

    await queryInterface.removeColumn(
      "Users",
      "subscriptionBonusOfUserId"
    );

    await queryInterface.removeColumn(
      "Users",
      "isSubscriptionBonus"
    );

    await queryInterface.removeColumn(
      "Users",
      "subscriptionSnapshot"
    );

    await queryInterface.removeColumn(
      "Users",
      "subscriptionCheckedAt"
    );

    await queryInterface.removeColumn(
      "Users",
      "subscriptionIdAtPurchase"
    );

    await queryInterface.removeColumn(
      "Users",
      "hadActiveSubscriptionAtPurchase"
    );
  },
};