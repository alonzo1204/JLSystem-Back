// migrations/XXXXXXXXXXXX-add-payment-validation-to-subscriptions.js
"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    // 1) Agregar el nuevo valor al ENUM (Postgres)
    // Nota: si ya existe, no falla, pero por seguridad lo envolvemos en TRY/CATCH.
    try {
      await queryInterface.sequelize.query(`
        DO $$ BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_type t
            JOIN pg_enum e ON t.oid = e.enumtypid
            WHERE t.typname = 'enum_Subscriptions_status' AND e.enumlabel = 'pending_validation'
          ) THEN
            ALTER TYPE "enum_Subscriptions_status" ADD VALUE 'pending_validation';
          END IF;
        END $$;
      `);
    } catch (e) {
      // En algunos entornos el nombre del enum puede variar; si falla, imprimimos el error para ajustarlo.
      console.warn("Enum alter warning:", e.message);
    }

    // 2) Agregar columna paymentValidated
    await queryInterface.addColumn("Subscriptions", "paymentValidated", {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });

    // 3) Opcional: migrar suscripciones activas sin validación a "pending_validation"
    //    (Descomenta si quieres forzar que todo pase por validación)
    // await queryInterface.sequelize.query(`
    //   UPDATE "Subscriptions"
    //   SET status = 'pending_validation'
    //   WHERE status = 'active' AND "paymentValidated" = false;
    // `);
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn("Subscriptions", "paymentValidated");
    // No removemos el valor del ENUM (no es trivial en PG y no es necesario).
  },
};
