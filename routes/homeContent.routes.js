const router = require("express").Router();
const ctrl = require("../controllers/homeContent.controller");
const { verifyAdmin } = require("../middleware/auth");

router.get("/", ctrl.get); // Pública: la usa el home
router.put("/", verifyAdmin, ctrl.update);

module.exports = router;
