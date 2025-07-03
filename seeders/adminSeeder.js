const bcrypt = require('bcrypt');
const sequelize = require('../db/connection');
const Admin = require('../models/admin'); // Ya es un modelo válido

async function createAdmin() {
  await sequelize.sync(); // Asegura que la tabla existe

  const hashedPassword = await bcrypt.hash('admin', 10);

  await Admin.create({
    name: "JL",
    email: 'admin@umbrellahub.com',
    password: hashedPassword,
    role: 'admin',
  });

  console.log('✅ Admin creado con éxito');
  process.exit();
}

createAdmin();
