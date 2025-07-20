const Vehicle = require("../models/vehicle");

// GET all vehicles
exports.getAllVehicles = async (req, res) => {
  try {
    const vehicles = await Vehicle.findAll({ order: [["id", "DESC"]] });
    res.json(vehicles);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch vehicles" });
  }
};

// GET vehicle by ID
exports.getVehicleById = async (req, res) => {
  try {
    const vehicle = await Vehicle.findByPk(req.params.id);
    if (!vehicle) return res.status(404).json({ error: "Vehicle not found" });
    res.json(vehicle);
  } catch (error) {
    res.status(500).json({ error: "Error fetching vehicle" });
  }
};

// CREATE new vehicle
exports.createVehicle = async (req, res) => {
  try {
    const vehicle = await Vehicle.create(req.body);
    res.status(201).json(vehicle);
  } catch (error) {
    res
      .status(400)
      .json({ error: "Failed to create vehicle", details: error.message });
  }
};

// UPDATE vehicle by ID
exports.updateVehicle = async (req, res) => {
  try {
    const vehicle = await Vehicle.findByPk(req.params.id);
    if (!vehicle) return res.status(404).json({ error: "Vehicle not found" });

    await vehicle.update(req.body);
    res.json(vehicle);
  } catch (error) {
    res
      .status(400)
      .json({ error: "Failed to update vehicle", details: error.message });
  }
};

// DELETE vehicle by ID
exports.deleteVehicle = async (req, res) => {
  try {
    const vehicle = await Vehicle.findByPk(req.params.id);
    if (!vehicle) return res.status(404).json({ error: "Vehicle not found" });

    await vehicle.destroy();
    res.json({ message: "Vehicle deleted successfully" });
  } catch (error) {
    res.status(500).json({ error: "Failed to delete vehicle" });
  }
};

//LISTA PUBLICA DE Vehiculos
exports.getPublicVehicles = async (req, res) => {
  try {
    const vehicle = await Vehicle.findAll({
      where: { status: true },
      order: [["id", "DESC"]],
    });
    res.json(vehicle);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch active vehicles" });
  }
};

exports.getUsedPublicVehicles = async (req, res) => {
  try {
    const vehicle = await Vehicle.findAll({
      where: { type: 'used',status: true },
      order: [["id", "DESC"]],
    });
    res.json(vehicle);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch active vehicles" });
  }
};

exports.getNewPublicVehicles = async (req, res) => {
  try {
    const vehicle = await Vehicle.findAll({
      where: { type: 'new',status: true },
      order: [["id", "DESC"]],
    });
    res.json(vehicle);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch active vehicles" });
  }
};

// backend - controller
exports.getUsedVehicles = async (_, res) => {
  try {
    const usedVehicles = await Vehicle.findAll({
      where: { type: 'used' },
      order: [['createdAt', 'DESC']], // opcional
    });

    res.json(usedVehicles);
  } catch (error) {
    console.error('Error al obtener vehículos usados:', error);
    res.status(500).json({ message: 'Error al obtener vehículos usados' });
  }
};

// backend - controller
exports.getNewVehicles = async (_, res) => {
  try {
    const newVehicles = await Vehicle.findAll({
      where: { type: 'new' },
      order: [['createdAt', 'DESC']], // opcional
    });

    res.json(newVehicles);
  } catch (error) {
    console.error('Error al obtener vehículos usados:', error);
    res.status(500).json({ message: 'Error al obtener vehículos usados' });
  }
};