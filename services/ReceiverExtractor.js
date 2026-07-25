const TextNormalizer = require("./TextNormalizer");

class ReceiverExtractor {

    constructor() {

        this.labels = [

            "Destinatario",
            "Beneficiario",
            "Recibe",
            "Recibió",
            "Recibira",
            "Recibirá",
            "Para",
            "A favor de",
            "Titular",
            "Nombre",
            "Cliente",
            "Contacto"

        ];

    }

    extract(ocrResult) {

        const normalized = TextNormalizer.normalize(
            ocrResult?.text || ""
        );

        const lines = normalized.normalized
            .split("\n")
            .map(line => line.trim())
            .filter(Boolean);

        const candidates = [];

        for (let i = 0; i < lines.length; i++) {

            const line = lines[i];

            const lower = line.toLowerCase();

            for (const label of this.labels) {

                if (!lower.includes(label.toLowerCase()))
                    continue;

                // Caso:
                // Destinatario: JUAN PEREZ

                const inline = line
                    .replace(new RegExp(label, "i"), "")
                    .replace(/^:/, "")
                    .trim();

                if (this.isValidName(inline)) {

                    candidates.push({
                        value: inline,
                        confidence: 1,
                        source: "INLINE"
                    });

                }

                // Caso:
                // Destinatario
                // JUAN PEREZ

                if (i + 1 < lines.length) {

                    const next = lines[i + 1].trim();

                    if (this.isValidName(next)) {

                        candidates.push({
                            value: next,
                            confidence: 0.98,
                            source: "NEXT_LINE"
                        });

                    }

                }

            }

        }

        if (!candidates.length)
            return null;

        candidates.sort((a, b) => {

            if (b.confidence !== a.confidence)
                return b.confidence - a.confidence;

            return b.value.length - a.value.length;

        });

        return candidates[0];

    }

    isValidName(text) {

        if (!text)
            return false;

        if (text.length < 4)
            return false;

        if (/\d{5,}/.test(text))
            return false;

        if (/S\/|PEN|Monto|Fecha|Hora|Operación/i.test(text))
            return false;

        const letters = text.match(/[A-Za-zÁÉÍÓÚÑáéíóúñ]/g);

        if (!letters)
            return false;

        return letters.length >= 4;

    }

}

module.exports = new ReceiverExtractor();