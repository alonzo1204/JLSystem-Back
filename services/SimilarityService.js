class SimilarityService {

    similarity(a, b) {

        if (!a || !b)
            return 0;

        a = this.normalize(a);
        b = this.normalize(b);

        if (a === b)
            return 1;

        const distance = this.levenshtein(a, b);

        const max = Math.max(a.length, b.length);

        if (max === 0)
            return 1;

        return (max - distance) / max;

    }

    equals(a, b, threshold = 0.90) {

        return this.similarity(a, b) >= threshold;

    }

    normalize(text) {

        return text

            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")

            .toUpperCase()

            .replace(/\s+/g, " ")

            .replace(/[^A-Z0-9 ]/g, "")

            .trim();

    }

    levenshtein(a, b) {

        const matrix = [];

        for (let i = 0; i <= b.length; i++) {

            matrix[i] = [i];

        }

        for (let j = 0; j <= a.length; j++) {

            matrix[0][j] = j;

        }

        for (let i = 1; i <= b.length; i++) {

            for (let j = 1; j <= a.length; j++) {

                if (b.charAt(i - 1) === a.charAt(j - 1)) {

                    matrix[i][j] = matrix[i - 1][j - 1];

                }
                else {

                    matrix[i][j] = Math.min(

                        matrix[i - 1][j - 1] + 1,

                        matrix[i][j - 1] + 1,

                        matrix[i - 1][j] + 1

                    );

                }

            }

        }

        return matrix[b.length][a.length];

    }

}

module.exports = new SimilarityService();