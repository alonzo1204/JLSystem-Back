const Event = require("../models/event");
const HomeContent = require("../models/homeContent");
const { validateHomeContent } = require("../validators/homeContent.validator");

const HOME_CONTENT_ID = 1;

const toPublic = (row) => ({
  bannerDesktopUrl: row.bannerDesktopUrl,
  bannerMobileUrl: row.bannerMobileUrl,
  galleryImages: row.galleryImages,
  eventIds: row.eventIds,
});

// content null: aún no se ha configurado y el front usa sus valores por defecto
exports.get = async (_req, res) => {
  try {
    const row = await HomeContent.findByPk(HOME_CONTENT_ID);
    return res.json({ content: row ? toPublic(row) : null });
  } catch (error) {
    console.error("Error al obtener el contenido del home:", error);
    return res
      .status(500)
      .json({ message: "Error al obtener el contenido del home" });
  }
};

exports.update = async (req, res) => {
  const { value, error: invalid } = validateHomeContent(req.body);
  if (invalid) return res.status(400).json({ message: invalid });

  try {
    if (value.eventIds.length) {
      const found = await Event.count({ where: { id: value.eventIds } });
      if (found !== value.eventIds.length) {
        return res
          .status(400)
          .json({ message: "Alguno de los eventos seleccionados ya no existe" });
      }
    }

    await HomeContent.upsert({
      id: HOME_CONTENT_ID,
      ...value,
      updatedByAdminId: req.user.id ?? null,
    });
    return res.json({ content: value });
  } catch (error) {
    console.error("Error al guardar el contenido del home:", error);
    return res
      .status(500)
      .json({ message: "Error al guardar el contenido del home" });
  }
};
