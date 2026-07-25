class TextNormalizer {

    normalize(text = "") {

        const original = text || "";

        const normalized = original

            // Saltos Windows
            .replace(/\r/g, "")

            // Tabs
            .replace(/\t/g, " ")

            // Espacios repetidos
            .replace(/[ ]{2,}/g, " ")

            // Muchas líneas vacías
            .replace(/\n{2,}/g, "\n")

            // Espacios antes/después del salto
            .replace(/ *\n */g, "\n")

            // S /
            .replace(/S\s*\.\s*\//gi, "S/")
            .replace(/S\s*\/\s*/gi, "S/")

            // OCR rompe "Nro ."
            .replace(/Nro\s*\./gi, "Nro.")

            // OCR rompe "No ."
            .replace(/No\s*\./gi, "No.")

            // Correcciones comunes
            .replace(/Codigo/gi, "Código")
            .replace(/Numero/gi, "Número")
            .replace(/Operacion/gi, "Operación")

            .trim();

        const singleLine = normalized

            .replace(/\n/g, " ")

            .replace(/[ ]{2,}/g, " ")

            .trim();

        const lower = singleLine.toLowerCase();

        return {

            original,

            normalized,

            singleLine,

            lower

        };

    }

}

module.exports = new TextNormalizer();