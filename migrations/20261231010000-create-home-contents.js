"use strict";

// Solo crea una tabla nueva. Es idempotente porque sync() también la crea al
// arrancar la aplicación.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `CREATE TABLE IF NOT EXISTS "HomeContents" (
         "id" INTEGER PRIMARY KEY,
         "bannerDesktopUrl" TEXT NOT NULL,
         "bannerMobileUrl" TEXT NOT NULL,
         "galleryImages" JSONB NOT NULL DEFAULT '[]',
         "eventIds" JSONB NOT NULL DEFAULT '[]',
         "updatedByAdminId" INTEGER,
         "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
         "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL
       )`
    );
  },

  async down(queryInterface) {
    await queryInterface.dropTable("HomeContents");
  },
};
