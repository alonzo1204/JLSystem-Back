// migrations/XXXXXXXXXX-alter-subscriptions-enum-add-grace-expired.js
"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    // Agregar valores nuevos de forma segura en PG (no se puede quitar 'trial' sin recrear el enum)
    const addValue = async (value) => {
      await queryInterface.sequelize.query(`
        DO $$ BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_type t
            JOIN pg_enum e ON t.oid = e.enumtypid
            WHERE t.typname = 'enum_Subscriptions_status' AND e.enumlabel = '${value}'
          ) THEN
            ALTER TYPE "enum_Subscriptions_status" ADD VALUE '${value}';
          END IF;
        END $$;
      `);
    };

    await addValue("pending_validation");
    await addValue("canceled_grace");
    await addValue("canceled_expired");

    // Asegurar columna paymentValidated (si ya existe, ignorar)
    const table = "Subscriptions";
    const [cols] = await queryInterface.sequelize.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name='${table}' AND column_name='paymentValidated';
    `);
    if (!cols.length) {
      await queryInterface.addColumn(table, "paymentValidated", {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
    }
  },

  async down() {
    // No removemos valores del enum para no romper dependencias.
  },
};
