const TextNormalizer = require("./TextNormalizer");

class DateExtractor {

    constructor() {

        this.patterns = [

            // 20/07/2026
            /\b(\d{1,2}\/\d{1,2}\/\d{4})\b/g,

            // 20-07-2026
            /\b(\d{1,2}-\d{1,2}-\d{4})\b/g,

            // 20 Jul 2026
            /\b(\d{1,2}\s+[A-Za-zÁÉÍÓÚáéíóú.]+\s+\d{4})\b/g,

            // 20 de julio de 2026
            /\b(\d{1,2}\s+de\s+[A-Za-zÁÉÍÓÚáéíóú]+\s+de\s+\d{4})\b/gi,

            // Fecha: 20/07/2026
            /fecha[:\s]+(\d{1,2}[\/-]\d{1,2}[\/-]\d{4})/gi

        ];

        this.timePatterns = [

            // 08:35
            /\b(\d{1,2}:\d{2})\b/g,

            // 08:35:45
            /\b(\d{1,2}:\d{2}:\d{2})\b/g,

            // 08:35 PM
            /\b(\d{1,2}:\d{2}\s*(AM|PM|a\.m\.|p\.m\.))/gi

        ];

    }

    extract(ocrResult) {

        const normalized = TextNormalizer.normalize(
            ocrResult?.text || ""
        );

        const text = normalized.singleLine;

        const date = this.findFirst(text, this.patterns);

        if (!date)
            return null;

        const time = this.findFirst(text, this.timePatterns);

        return {

            date: date.value,

            time: time ? time.value : null,

            iso: this.toISO(date.value, time?.value),

            confidence: 0.98

        };

    }

    findFirst(text, patterns) {

        for (const pattern of patterns) {

            const match = pattern.exec(text);

            if (match) {

                pattern.lastIndex = 0;

                return {

                    value: match[1],

                    raw: match[0]

                };

            }

            pattern.lastIndex = 0;

        }

        return null;

    }

    toISO(date, time) {

        try {

            let day;
            let month;
            let year;

            const months = {

                ene: 1,
                enero: 1,

                feb: 2,
                febrero: 2,

                mar: 3,
                marzo: 3,

                abr: 4,
                abril: 4,

                may: 5,
                mayo: 5,

                jun: 6,
                junio: 6,

                jul: 7,
                julio: 7,

                ago: 8,
                agosto: 8,

                sep: 9,
                septiembre: 9,
                set: 9,
                setiembre: 9,

                oct: 10,
                octubre: 10,

                nov: 11,
                noviembre: 11,

                dic: 12,
                diciembre: 12

            };

            if (date.includes("/")) {

                [day, month, year] = date.split("/");

            }

            else if (date.includes("-")) {

                [day, month, year] = date.split("-");

            }

            else {

                const cleaned = date
                    .replace(/de/gi, "")
                    .replace(/\./g, "")
                    .trim();

                const parts = cleaned.split(/\s+/);

                day = parts[0];

                month = months[parts[1].toLowerCase()];

                year = parts[2];

            }

            if (!time)
                time = "00:00";

            time = time
                .replace(/a\.m\./i, "AM")
                .replace(/p\.m\./i, "PM")
                .trim();

            if (time.includes("AM") || time.includes("PM")) {

                let [clock, period] = time.split(/\s+/);

                let [h, m] = clock.split(":").map(Number);

                if (period.toUpperCase() === "PM" && h < 12)
                    h += 12;

                if (period.toUpperCase() === "AM" && h === 12)
                    h = 0;

                time = `${String(h).padStart(2, "0")}:${m.toString().padStart(2, "0")}`;

            }

            return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${time}`;

        }
        catch {

            return null;

        }

    }

}

module.exports = new DateExtractor();