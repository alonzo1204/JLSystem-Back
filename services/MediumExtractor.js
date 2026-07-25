const TextNormalizer = require("./TextNormalizer");

class MediumExtractor {

    constructor() {

        this.mediums = [

            {
                medium: "YAPE",
                confidence: 1,
                patterns: [
                    /\byape\b/i,
                    /envi[oó]\s+por\s+yape/i,
                    /transferencia\s+por\s+yape/i,
                    /pago\s+por\s+yape/i
                ]
            },

            {
                medium: "PLIN",
                confidence: 1,
                patterns: [
                    /\bplin\b/i,
                    /envi[oó]\s+por\s+plin/i,
                    /transferencia\s+por\s+plin/i,
                    /pago\s+por\s+plin/i
                ]
            },

            {
                medium: "TRANSFER",
                confidence: 0.95,
                patterns: [
                    /transferencia/i,
                    /transferiste/i,
                    /transferencia\s+exitosa/i,
                    /transferencia\s+realizada/i
                ]
            },

            {
                medium: "QR",
                confidence: 0.90,
                patterns: [
                    /\bc[oó]digo\s+qr\b/i,
                    /\bqr\b/i,
                    /escaneaste/i,
                    /pago\s+qr/i
                ]
            }

        ];

    }

    extract(ocrResult) {

        const normalized = TextNormalizer.normalize(
            ocrResult?.text || ""
        );

        const text = normalized.singleLine;

        const matches = [];

        for (const medium of this.mediums) {

            for (const pattern of medium.patterns) {

                const result = pattern.exec(text);

                if (!result)
                    continue;

                matches.push({

                    medium: medium.medium,

                    confidence: medium.confidence,

                    matchedText: result[0],

                    position: result.index

                });

                break;

            }

        }

        if (!matches.length)
            return null;

        matches.sort((a, b) => {

            if (b.confidence !== a.confidence)
                return b.confidence - a.confidence;

            return a.position - b.position;

        });

        return matches[0];

    }

}

module.exports = new MediumExtractor();