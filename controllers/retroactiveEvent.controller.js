const {
  changeSelection,
  describeSelection,
} = require("../services/retroactiveSettings.service");

const MESSAGES = {
  EVENT_NOT_FOUND: [404, "Evento no encontrado"],
  SCHEMA_NOT_READY: [503, "Las tablas de retroactividad aún no existen"],
};

async function change(req, res, eventId) {
  try {
    const { reason } = await changeSelection({ eventId, adminId: req.user.id });

    if (reason) {
      const [status, message] = MESSAGES[reason] || [
        409,
        "El evento no admite retroactividad",
      ];
      return res.status(status).json({ message, code: reason });
    }

    return res.json(await describeSelection());
  } catch (error) {
    console.error("Error en evento retroactivo:", error);
    return res
      .status(500)
      .json({ message: "Error al cambiar el evento retroactivo" });
  }
}

exports.get = async (_req, res) => {
  try {
    return res.json(await describeSelection());
  } catch (error) {
    console.error("Error en evento retroactivo:", error);
    return res
      .status(500)
      .json({ message: "Error al consultar el evento retroactivo" });
  }
};

exports.set = (req, res) => {
  const eventId = req.body?.eventId;

  if (!Number.isInteger(eventId) || eventId <= 0) {
    return res.status(400).json({ message: "eventId inválido" });
  }
  return change(req, res, eventId);
};

exports.clear = (req, res) => change(req, res, null);
