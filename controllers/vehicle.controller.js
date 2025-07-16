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
