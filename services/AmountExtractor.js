const TextNormalizer = require("./TextNormalizer");

class AmountExtractor {

    extract(ocrResult) {

        const normalized = TextNormalizer.normalize(
            ocrResult?.text || ""
        );

        const candidates = [];

        const patterns = [

            // S/30.00
            /S\/\s*([0-9]+(?:[.,][0-9]{1,2})?)/gi,

            // PEN 30.00
            /PEN\s*([0-9]+(?:[.,][0-9]{1,2})?)/gi

        ];

        for (const pattern of patterns) {

            let match;

            while ((match = pattern.exec(normalized.singleLine)) !== null) {

                const amount = this.normalize(match[1]);

                if (amount === null) {
                    continue;
                }

                candidates.push({

                    value: amount,

                    raw: match[0],

                    position: match.index,

                    confidence: this.calculateConfidence(match)

                });

            }

        }

        return this.selectBestCandidate(candidates);

    }

    normalize(value) {

        if (!value) {
            return null;
        }

        value = value
            .replace(",", ".")
            .replace(/[^\d.]/g, "");

        const number = Number(value);

        if (Number.isNaN(number)) {
            return null;
        }

        return number;

    }

    calculateConfidence(match) {

        const raw = match[0].toLowerCase();

        if (raw.includes("s/"))
            return 1;

        if (raw.includes("pen"))
            return 0.95;

        return 0.90;

    }

    selectBestCandidate(candidates) {

        if (!candidates.length)
            return null;

        candidates.sort((a, b) => {

            if (b.confidence !== a.confidence)
                return b.confidence - a.confidence;

            return a.position - b.position;

        });

        return candidates[0];

    }

}

module.exports = new AmountExtractor();