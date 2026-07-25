const TextNormalizer = require("./TextNormalizer");

class OperationExtractor {

    constructor() {

        this.patterns = [

            // Número de operación
            /(?:n[uú]mero|nro\.?|no\.?)\s*de\s*operaci[oó]n\s*:?\s*([A-Z0-9.\-]{5,})/gi,

            // Código de operación
            /c[oó]digo\s*de\s*operaci[oó]n\s*:?\s*([A-Z0-9.\-]{5,})/gi,

            // Folio de operación
            /folio\s*de\s*operaci[oó]n\s*:?\s*([A-Z0-9.\-]{5,})/gi,

            // Nro. Operación
            /nro\.?\s*operaci[oó]n\s*:?\s*([A-Z0-9.\-]{5,})/gi,

            // Operación
            /operaci[oó]\s*:?\s*([A-Z0-9.\-]{5,})/gi

        ];

    }

    extract(ocrResult) {

        const normalized = TextNormalizer.normalize(
            ocrResult?.text || ""
        );

        const text = normalized.singleLine;

        const candidates = [];

        for (const pattern of this.patterns) {

            let match;

            while ((match = pattern.exec(text)) !== null) {

                const value = this.normalize(match[1]);

                if (!value) {
                    continue;
                }

                candidates.push({

                    value,

                    raw: match[0],

                    position: match.index,

                    length: value.length,

                    hasLetters: /[A-Z]/i.test(value),

                    hasNumbers: /\d/.test(value)

                });

            }

            // Reinicia el estado del regex para futuras ejecuciones
            pattern.lastIndex = 0;

        }

        const unique = this.removeDuplicates(candidates);

        if (!unique.length) {
            return null;
        }

        unique.sort((a, b) => {

            if (b.length !== a.length) {
                return b.length - a.length;
            }

            return a.position - b.position;

        });

        return unique[0];

    }

    normalize(value) {

        if (!value) {
            return null;
        }

        return value
            .replace(/\./g, "")
            .replace(/\s/g, "")
            .trim()
            .toUpperCase();

    }

    removeDuplicates(candidates) {

        const map = new Map();

        for (const candidate of candidates) {
            map.set(candidate.value, candidate);
        }

        return [...map.values()];

    }

}

module.exports = new OperationExtractor();