const sharp = require("sharp");

class ImagePreprocessor {

    async process(imageBuffer) {

        if (!Buffer.isBuffer(imageBuffer)) {
            throw new Error("Invalid image buffer.");
        }

        return await sharp(imageBuffer)

            // Corrige orientación del celular (EXIF)
            .rotate()

            // Evita imágenes gigantes sin perder calidad
            .resize({
                width: 2200,
                withoutEnlargement: true
            })

            // Escala de grises
            .grayscale()

            // Mejora contraste automáticamente
            .normalize()

            // Aumenta nitidez del texto
            .sharpen()

            // OCR trabaja mejor con PNG
            .png()

            .toBuffer();

    }

}

module.exports = new ImagePreprocessor();