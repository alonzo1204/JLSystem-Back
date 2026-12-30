const MAX_GALLERY_IMAGES = 20;
const MAX_EVENTS = 10;
const MAX_URL_LENGTH = 2048;

// URL https (Firebase) o una imagen incluida en el front (assets/...)
function isImageUrl(value) {
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH) return false;
  if (value.startsWith("assets/")) return !value.includes("..");

  try {
    return new URL(value).protocol === "https:";
  } catch (error) {
    return false;
  }
}

/** Devuelve { value } con los campos admitidos, o { error }. */
function validateHomeContent(body) {
  const { bannerDesktopUrl, bannerMobileUrl, galleryImages, eventIds } =
    body || {};

  if (!isImageUrl(bannerDesktopUrl)) {
    return { error: "El banner de escritorio no es una imagen válida" };
  }
  if (!isImageUrl(bannerMobileUrl)) {
    return { error: "El banner móvil no es una imagen válida" };
  }
  if (!Array.isArray(galleryImages) || !galleryImages.every(isImageUrl)) {
    return { error: "El carrusel contiene imágenes no válidas" };
  }
  if (galleryImages.length > MAX_GALLERY_IMAGES) {
    return { error: `El carrusel admite hasta ${MAX_GALLERY_IMAGES} imágenes` };
  }
  if (
    !Array.isArray(eventIds) ||
    !eventIds.every((id) => Number.isInteger(id) && id > 0) ||
    new Set(eventIds).size !== eventIds.length
  ) {
    return { error: "La lista de eventos no es válida" };
  }
  if (eventIds.length > MAX_EVENTS) {
    return { error: `Se pueden mostrar hasta ${MAX_EVENTS} eventos` };
  }

  return {
    value: { bannerDesktopUrl, bannerMobileUrl, galleryImages, eventIds },
  };
}

module.exports = { isImageUrl, validateHomeContent };
