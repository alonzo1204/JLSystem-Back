const Tesseract = require("tesseract.js");

class OcrEngine {

    async extract(imageBuffer) {

        if (!Buffer.isBuffer(imageBuffer)) {
            throw new Error("Invalid image buffer.");
        }

        try {

            const { data } = await Tesseract.recognize(
                imageBuffer,
                "spa+eng",
                {
                    logger: () => { }
                }
            );

            return {

                text: data.text,

                confidence: data.confidence,

                words: data.words,

                lines: data.lines

            };

        } catch (error) {

            throw new Error(`OCR failed: ${error.message}`);

        }

    }

}

module.exports = new OcrEngine();