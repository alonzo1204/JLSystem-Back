"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();

    try {
      /*
       * 1. Nuevas columnas para manejar el pool.
       *
       * Se dejan temporalmente como nullable porque la tabla ya contiene
       * tickets antiguos que todavía no tienen estos valores.
       */

      await queryInterface.addColumn(
        "RaffleNumbers",
        "sequence",
        {
          type: Sequelize.INTEGER,
          allowNull: true,
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "RaffleNumbers",
        "prefixIndex",
        {
          type: Sequelize.INTEGER,
          allowNull: true,
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "RaffleNumbers",
        "suffix",
        {
          type: Sequelize.INTEGER,
          allowNull: true,
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "RaffleNumbers",
        "blockNumber",
        {
          type: Sequelize.INTEGER,
          allowNull: true,
        },
        { transaction }
      );

      /*
       * Los registros que ya existen pertenecen a usuarios,
       * por eso inicialmente usamos ASSIGNED.
       */
      await queryInterface.addColumn(
        "RaffleNumbers",
        "status",
        {
          type: Sequelize.ENUM("AVAILABLE", "ASSIGNED", "VOID"),
          allowNull: false,
          defaultValue: "ASSIGNED",
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "RaffleNumbers",
        "assignedAt",
        {
          type: Sequelize.DATE,
          allowNull: true,
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "RaffleNumbers",
        "voidedAt",
        {
          type: Sequelize.DATE,
          allowNull: true,
        },
        { transaction }
      );

      await queryInterface.addColumn(
        "RaffleNumbers",
        "voidReason",
        {
          type: Sequelize.STRING(255),
          allowNull: true,
        },
        { transaction }
      );

      /*
       * Opcional, pero muy recomendable:
       * identifica todos los tickets entregados en una misma validación.
       */
      await queryInterface.addColumn(
        "RaffleNumbers",
        "assignmentId",
        {
          type: Sequelize.UUID,
          allowNull: true,
        },
        { transaction }
      );

      /*
       * 2. Permitir NULL en datos del comprador.
       *
       * Un ticket AVAILABLE todavía no tiene dueño.
       */

      await queryInterface.sequelize.query(
        `
        ALTER TABLE "RaffleNumbers"
        ALTER COLUMN "code" DROP NOT NULL;
        `,
        { transaction }
      );

      await queryInterface.sequelize.query(
        `
        ALTER TABLE "RaffleNumbers"
        ALTER COLUMN "dni" DROP NOT NULL;
        `,
        { transaction }
      );

      await queryInterface.sequelize.query(
        `
        ALTER TABLE "RaffleNumbers"
        ALTER COLUMN "name" DROP NOT NULL;
        `,
        { transaction }
      );

      await queryInterface.sequelize.query(
        `
        ALTER TABLE "RaffleNumbers"
        ALTER COLUMN "userId" DROP NOT NULL;
        `,
        { transaction }
      );

      /*
       * 3. Marcar la fecha de asignación en registros antiguos.
       *
       * Como ya estaban asignados, usamos createdAt como referencia.
       */
      await queryInterface.sequelize.query(
        `
        UPDATE "RaffleNumbers"
        SET
          "status" = 'ASSIGNED',
          "assignedAt" = COALESCE("assignedAt", "createdAt")
        WHERE "userId" IS NOT NULL;
        `,
        { transaction }
      );

      /*
       * 4. Índices y restricciones.
       */

      await queryInterface.addIndex(
        "RaffleNumbers",
        ["eventId", "number"],
        {
          name: "raffle_numbers_event_number_unique",
          unique: true,
          transaction,
        }
      );

      await queryInterface.addIndex(
        "RaffleNumbers",
        ["eventId", "sequence"],
        {
          name: "raffle_numbers_event_sequence_unique",
          unique: true,
          transaction,
        }
      );

      await queryInterface.addIndex(
        "RaffleNumbers",
        ["eventId", "status"],
        {
          name: "raffle_numbers_event_status_index",
          transaction,
        }
      );

      await queryInterface.addIndex(
        "RaffleNumbers",
        ["eventId", "userId"],
        {
          name: "raffle_numbers_event_user_index",
          transaction,
        }
      );

      await queryInterface.addIndex(
        "RaffleNumbers",
        ["eventId", "blockNumber"],
        {
          name: "raffle_numbers_event_block_index",
          transaction,
        }
      );

      await queryInterface.addIndex(
        "RaffleNumbers",
        ["eventId", "assignmentId"],
        {
          name: "raffle_numbers_event_assignment_index",
          transaction,
        }
      );

      /*
       * Después de migrar los datos antiguos, el valor por defecto
       * para los nuevos tickets debe ser AVAILABLE.
       */
      await queryInterface.changeColumn(
        "RaffleNumbers",
        "status",
        {
          type: Sequelize.ENUM("AVAILABLE", "ASSIGNED", "VOID"),
          allowNull: false,
          defaultValue: "AVAILABLE",
        },
        { transaction }
      );

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();

    try {
      await queryInterface.removeIndex(
        "RaffleNumbers",
        "raffle_numbers_event_assignment_index",
        { transaction }
      );

      await queryInterface.removeIndex(
        "RaffleNumbers",
        "raffle_numbers_event_block_index",
        { transaction }
      );

      await queryInterface.removeIndex(
        "RaffleNumbers",
        "raffle_numbers_event_user_index",
        { transaction }
      );

      await queryInterface.removeIndex(
        "RaffleNumbers",
        "raffle_numbers_event_status_index",
        { transaction }
      );

      await queryInterface.removeIndex(
        "RaffleNumbers",
        "raffle_numbers_event_sequence_unique",
        { transaction }
      );

      await queryInterface.removeIndex(
        "RaffleNumbers",
        "raffle_numbers_event_number_unique",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "assignmentId",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "voidReason",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "voidedAt",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "assignedAt",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "status",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "blockNumber",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "suffix",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "prefixIndex",
        { transaction }
      );

      await queryInterface.removeColumn(
        "RaffleNumbers",
        "sequence",
        { transaction }
      );

      /*
       * Solo podrán volver a NOT NULL si no existen tickets AVAILABLE
       * con estos campos vacíos.
       */
      await queryInterface.sequelize.query(
        `
        ALTER TABLE "RaffleNumbers"
        ALTER COLUMN "code" SET NOT NULL;
        `,
        { transaction }
      );

      await queryInterface.sequelize.query(
        `
        ALTER TABLE "RaffleNumbers"
        ALTER COLUMN "dni" SET NOT NULL;
        `,
        { transaction }
      );

      await queryInterface.sequelize.query(
        `
        ALTER TABLE "RaffleNumbers"
        ALTER COLUMN "name" SET NOT NULL;
        `,
        { transaction }
      );

      await queryInterface.sequelize.query(
        `
        ALTER TABLE "RaffleNumbers"
        ALTER COLUMN "userId" SET NOT NULL;
        `,
        { transaction }
      );

      await transaction.commit();

      /*
       * PostgreSQL conserva el tipo ENUM después de quitar la columna.
       */
      await queryInterface.sequelize.query(
        `DROP TYPE IF EXISTS "enum_RaffleNumbers_status";`
      );
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};