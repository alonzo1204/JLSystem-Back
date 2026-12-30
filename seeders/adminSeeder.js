const bcrypt = require('bcrypt');
const sequelize = require('../db/connection');
const Admin = require('../models/admin'); // Ya es un modelo válido

async function createAdmin() {
  await sequelize.sync(); // Asegura que la tabla existe

  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
    throw new Error('Define ADMIN_EMAIL y ADMIN_PASSWORD (mínimo 12 caracteres)');
  }

  const hashedPassword = await bcrypt.hash(ADMIN_PASSWORD, 10);

  await Admin.create({
    name: "JL",
    email: ADMIN_EMAIL,
    password: hashedPassword,
    role: 'admin',
  });

  console.log('✅ Admin creado con éxito');
  process.exit();
}

createAdmin().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
