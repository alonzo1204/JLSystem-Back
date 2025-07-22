const express = require("express");
const router = express.Router();
const vehicleController = require("../controllers/vehicle.controller");
const { verifyAdmin } = require("../middleware/auth");

//
// 🌐 RUTAS PÚBLICAS
//
router.get("/used-public-vehicles", vehicleController.getUsedPublicVehicles); //lista publica usados
router.get("/new-public-vehicles", vehicleController.getNewPublicVehicles); //lista publica nuevos

//
// 🔐 RUTAS ADMIN (PROTEGIDAS)
//
router.get("/used-vehicles", verifyAdmin, vehicleController.getUsedVehicles);
router.get("/new-vehicles", verifyAdmin, vehicleController.getNewVehicles);
router.get("/", verifyAdmin, vehicleController.getAllVehicles);
router.get("/:id", verifyAdmin, vehicleController.getVehicleById);
router.post("/", verifyAdmin, vehicleController.createVehicle);
router.put("/:id", verifyAdmin, vehicleController.updateVehicle);
router.delete("/:id", verifyAdmin, vehicleController.deleteVehicle);

module.exports = router;
