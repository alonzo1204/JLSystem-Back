const TextNormalizer = require("./TextNormalizer");

class EntityExtractor {

    constructor() {

        this.entities = [

            {
                entity: "BCP",
                confidence: 1,
                patterns: [
                    /\bbcp\b/i,
                    /banco\s+de\s+cr[eé]dito/i,
                    /viabcp/i
                ]
            },

            {
                entity: "BBVA",
                confidence: 1,
                patterns: [
                    /\bbbva\b/i,
                    /bbva\s+per[uú]/i
                ]
            },

            {
                entity: "INTERBANK",
                confidence: 1,
                patterns: [
                    /\binterbank\b/i
                ]
            },

            {
                entity: "SCOTIABANK",
                confidence: 1,
                patterns: [
                    /\bscotiabank\b/i,
                    /\bscotia\b/i
                ]
            },

            {
                entity: "BANCO_NACION",
                confidence: 1,
                patterns: [
                    /banco\s+de\s+la\s+naci[oó]n/i,
                    /\bbanco\s+nacion\b/i
                ]
            },

            {
                entity: "YAPE",
                confidence: 0.95,
                patterns: [
                    /\byape\b/i
                ]
            },

            {
                entity: "PLIN",
                confidence: 0.95,
                patterns: [
                    /\bplin\b/i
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

        for (const entity of this.entities) {

            for (const pattern of entity.patterns) {

                const result = pattern.exec(text);

                if (!result)
                    continue;

                matches.push({

                    entity: entity.entity,

                    confidence: entity.confidence,

                    position: result.index,

                    matchedText: result[0]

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

module.exports = new EntityExtractor();