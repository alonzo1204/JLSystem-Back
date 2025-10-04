"use strict";

// ⚠️ SIN transaction y con CREATE INDEX CONCURRENTLY
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = "EntryPasses";

    // 1) addColumn (rápido, pero puede pedir lock corto)
    const desc = await queryInterface.describeTable(table);
    if (!desc.userDni) {
      await queryInterface.addColumn(
        table,
        "userDni",
        { type: Sequelize.STRING(12), allowNull: true }
      );
    }

    // 2) backfill (UPDATE): es rápido, pero si hay muchas filas puede tardar; déjalo correr
    await queryInterface.sequelize.query(`
      UPDATE "EntryPasses" ep
      SET "userDni" = u.dni
      FROM "Users" u
      WHERE ep."userId" IS NOT NULL
        AND ep."userDni" IS NULL
        AND u.id = ep."userId";
    `);

    // 3) índice CONCURRENTLY (no dentro de TX)
    //    Si ya existe, caerá con error. Por eso lo envolvemos en try/catch.
    try {
      await queryInterface.sequelize.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_indexes
            WHERE schemaname = current_schema()
              AND indexname = 'idx_EntryPasses_userDni'
          ) THEN
            EXECUTE 'CREATE INDEX CONCURRENTLY idx_EntryPasses_userDni ON "EntryPasses"("userDni")';
          END IF;
        END$$;
      `);
    } catch (e) {
      console.warn("Aviso: índice concurrente pudo existir ya:", e.message);
    }

    // 4) userId nullable (opcional)
    if (desc.userId && desc.userId.allowNull === false) {
      await queryInterface.changeColumn(
        table,
        "userId",
        { type: Sequelize.INTEGER, allowNull: true }
      );
    }
  },

  async down(queryInterface, Sequelize) {
    const table = "EntryPasses";
    try {
      await queryInterface.sequelize.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_indexes
            WHERE schemaname = current_schema()
              AND indexname = 'idx_EntryPasses_userDni'
          ) THEN
            EXECUTE 'DROP INDEX CONCURRENTLY idx_EntryPasses_userDni';
          END IF;
        END$$;
      `);
    } catch {}

    const desc = await queryInterface.describeTable(table);
    if (desc.userDni) {
      await queryInterface.removeColumn(table, "userDni");
    }
  }
};
