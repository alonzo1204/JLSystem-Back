const router = require('express').Router();
const ctrl = require('../controllers/event.controller');
const { verifyAdmin } = require('../middleware/auth');

// Ruta pública (clientes pueden ver un evento específico)
router.get('/:id', ctrl.findOne);

// Rutas protegidas para admin
router.post('/', verifyAdmin, ctrl.create);
router.get('/', verifyAdmin, ctrl.findAll);
router.put('/:id', verifyAdmin, ctrl.update);
router.delete('/:id', verifyAdmin, ctrl.remove);

module.exports = router;