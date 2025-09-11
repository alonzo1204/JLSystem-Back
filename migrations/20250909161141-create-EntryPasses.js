'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const t = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.createTable('EntryPasses', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },

        // Relaciones
        eventId: {
          type: Sequelize.INTEGER, allowNull: false,
          references: { model: 'Events', key: 'id' },
          onUpdate: 'CASCADE', onDelete: 'CASCADE'
        },
        userId: { type: Sequelize.INTEGER, allowNull: true },
        purchaseId: { type: Sequelize.INTEGER, allowNull: true },

        // Código y estado
        code: { type: Sequelize.STRING(80), allowNull: false, unique: true },
        status: { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'UNUSED' }, // UNUSED | USED | VOID
        usedAt: { type: Sequelize.DATE, allowNull: true },
        usedBy: { type: Sequelize.INTEGER, allowNull: true }, // id de Staff (si aplica)
        deviceInfo: { type: Sequelize.JSONB, allowNull: true },
        notes: { type: Sequelize.TEXT, allowNull: true },

        // Opcional: si decides persistir imagen/URL del QR
        qrUrl: { type: Sequelize.TEXT, allowNull: true },

        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') }
      }, { transaction: t });

      // CHECK de estado (Postgres); ignora silenciosamente en otros motores
      try {
        await queryInterface.sequelize.query(
          `ALTER TABLE "EntryPasses"
           ADD CONSTRAINT entrypasses_status_check
           CHECK (status IN ('UNUSED','USED','VOID'));`,
          { transaction: t }
        );
      } catch (_) {}

      // Índices útiles
      await queryInterface.addIndex('EntryPasses', ['eventId', 'status'], { transaction: t });
      await queryInterface.addIndex('EntryPasses', ['userId'], { transaction: t });
      await queryInterface.addIndex('EntryPasses', ['purchaseId'], { transaction: t });

      // Comentarios (solo Postgres)
      try {
        await queryInterface.sequelize.query(
          `COMMENT ON TABLE "EntryPasses" IS 'Pases de entrada (QR de un solo uso)';`,
          { transaction: t }
        );
        await queryInterface.sequelize.query(
          `COMMENT ON COLUMN "EntryPasses"."code" IS 'Código único opaco para QR';`,
          { transaction: t }
        );
      } catch (_) {}

      await t.commit();
    } catch (err) {
      await t.rollback();
      throw err;
    }
  },

  down: async (queryInterface) => {
    const t = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.dropTable('EntryPasses', { transaction: t });
      await t.commit();
    } catch (err) {
      await t.rollback();
      throw err;
    }
  }
};
