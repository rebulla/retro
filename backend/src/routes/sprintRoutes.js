const express = require('express');
const router = express.Router();
const sprintController = require('../controllers/sprintController');
const { requireAuth, requireAdminOrSquadManager } = require('../middlewares/authMiddleware');

router.get('/active', sprintController.getActiveSprint);

router.get('/', requireAuth, requireAdminOrSquadManager, sprintController.getAllSprints);
router.put('/:id/activate', requireAuth, requireAdminOrSquadManager, sprintController.activateSprint);
router.put('/:id', requireAuth, requireAdminOrSquadManager, sprintController.updateSprint);
router.post('/', requireAuth, requireAdminOrSquadManager, sprintController.createSprint);
router.delete('/:id', requireAuth, requireAdminOrSquadManager, sprintController.deleteSprint);

module.exports = router;
