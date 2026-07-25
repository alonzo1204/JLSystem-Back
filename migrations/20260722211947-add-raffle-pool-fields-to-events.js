"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();

    try {
      await queryInterface.addColumn(
        "Events",
        "raffleMode",
        {
          type: Sequelize.ENUM("LEGACY", "INCREMENTAL_POOL"),
          allowNull: false,
          defaultValue: "LEGACY",
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "Events",
        "raffleStatus",
        {
          type: Sequelize.ENUM(
            "NOT_STARTED",
            "ACTIVE",
            "FINALIZED",
            "DRAWN"
          ),
          allowNull: false,
          defaultValue: "NOT_STARTED",
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "Events",
        "raffleBlockSize",
        {
          type: Sequelize.INTEGER,
          allowNull: false,
          defaultValue: 2000,
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "Events",
        "raffleCurrentCapacity",
        {
          type: Sequelize.INTEGER,
          allowNull: false,
          defaultValue: 0,
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "Events",
        "raffleMaxSuggested",
        {
          type: Sequelize.INTEGER,
          allowNull: false,
          defaultValue: 8000,
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "Events",
        "raffleManualExpansion",
        {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: true,
        },
        { transaction }
      );

      await queryInterface.addIndex(
        "Events",
        ["raffleMode", "raffleStatus"],
        {
          name: "events_raffle_mode_status_index",
          transaction,
        }
      );

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();

    try {
      await queryInterface.removeIndex(
        "Events",
        "events_raffle_mode_status_index",
        { transaction }
      );

      await queryInterface.removeColumn(
        "Events",
        "raffleManualExpansion",
        { transaction }
      );

      await queryInterface.removeColumn(
        "Events",
        "raffleMaxSuggested",
        { transaction }
      );

      await queryInterface.removeColumn(
        "Events",
        "raffleCurrentCapacity",
        { transaction }
      );

      await queryInterface.removeColumn(
        "Events",
        "raffleBlockSize",
        { transaction }
      );

      await queryInterface.removeColumn(
        "Events",
        "raffleStatus",
        { transaction }
      );

      await queryInterface.removeColumn(
        "Events",
        "raffleMode",
        { transaction }
      );

      await transaction.commit();

      await queryInterface.sequelize.query(
        'DROP TYPE IF EXISTS "enum_Events_raffleStatus";'
      );

      await queryInterface.sequelize.query(
        'DROP TYPE IF EXISTS "enum_Events_raffleMode";'
      );
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};