const { Op } = require("sequelize");

const RaffleNumber = require("../models/RaffleNumber");

const sequelize = RaffleNumber.sequelize;

// ==============================
// CONFIGURACION
// ==============================

const EVENT_ID = 30;

const USERS = [
    {
        tickets: 20,
        userId: 14007,
        code: "HFSEZK",
        dni: "73249197",
        email: "Anthonytsf11@gmail.com",
        name: "Jose Antonio Quispe Torres",
    },
    {
        tickets: 20,
        userId: 14406,
        code: "ZHY70U",
        dni: "48606937",
        email: "alex-sologuren@hotmail.com",
        name: "Jefferson Alexander Lopez Sologuren",
    },
    {
        tickets: 20,
        userId: 13017,
        code: "9U9VER",
        dni: "72213830",
        email: "v.renzoantonio@outlook.com",
        name: "Renzo Virto",
    },
    {
        tickets: 20,
        userId: 13471,
        code: "P84ZFG",
        dni: "74807283",
        email: "orlinchasnamote6@gmail.com",
        name: "Orlin Chasnamote",
    },
    {
        tickets: 20,
        userId: 14294,
        code: "7ZT6XF",
        dni: "77100686",
        email: "gavilanjosue745@gmail.com",
        name: "Josué Gavilan Ore",
    },
    {
        tickets: 20,
        userId: 14024,
        code: "NCA0HE",
        dni: "76244301",
        email: "alexander2002rivera@gmail.com",
        name: "ALEXANDER JOEL RIVERA SOLIS",
    },
    {
        tickets: 30,
        userId: 14449,
        code: "X2104K",
        dni: "78104985",
        email: "alonzo_1204@hotmail.com",
        name: "Victor Alonzo Baldeon Rodriguez",
    },
];

// ==============================
// ALGORITMO ORIGINAL
// ==============================

const letters = "ABCDEFGHIJKLMNÑOPQRSTUVWXYZ";

const MAX_PREFIXES = 52;

function getLetterPrefix(index) {
    if (index < letters.length) return letters[index];

    const dup = index - letters.length;

    if (dup >= 26) {
        throw new Error("Limite de prefijos alcanzado");
    }

    const letter = letters[dup];

    return letter + letter;
}

function shuffleArray(arr) {

    for (let i = arr.length - 1; i > 0; i--) {

        const j = Math.floor(Math.random() * (i + 1));

        [arr[i], arr[j]] = [arr[j], arr[i]];

    }

}

// ==============================
// GENERAR UNIVERSO
// ==============================

function generateUniverse(totalNumbers) {

    const base = Math.floor(totalNumbers / MAX_PREFIXES);

    const remainder = totalNumbers % MAX_PREFIXES;

    const allCodes = [];

    for (let prefixIndex = 0; prefixIndex < MAX_PREFIXES; prefixIndex++) {

        const prefix = getLetterPrefix(prefixIndex);

        const count = prefixIndex < remainder
            ? base + 1
            : base;

        for (let i = 1; i <= count; i++) {

            allCodes.push(`${prefix}${i}`);

        }

    }

    return allCodes.slice(0, totalNumbers);

}

// ==============================
// MAIN
// ==============================

(async () => {

    try {

        console.log("====================================");
        console.log(" GENERADOR DE TICKETS FALTANTES");
        console.log("====================================");

        // ---------------------------------

        const currentTickets = await RaffleNumber.count({
            where: {
                eventId: EVENT_ID,
            },
        });

        console.log("Tickets actuales :", currentTickets);


        if (currentTickets !== 6886) {

            throw new Error(
                `Se esperaban 6886 tickets y existen ${currentTickets}`
            );

        }

        // ---------------------------------

        const extraTickets =
            USERS.reduce(
                (acc, u) => acc + u.tickets,
                0
            );

        console.log("Tickets nuevos :", extraTickets);

        // ==========================================
        // GENERAR EL UNIVERSO NUEVO
        // ==========================================

        const totalTickets = currentTickets + extraTickets;

        console.log("Total final :", totalTickets);

        const newUniverse = generateUniverse(totalTickets);

        console.log(
            "Universo completo:",
            newUniverse.length
        );

        // ==========================================
        // OBTENER TODOS LOS CODIGOS EXISTENTES
        // ==========================================

        const existing =
            await RaffleNumber.findAll({

                where: {
                    eventId: EVENT_ID
                },

                attributes: ["number"],

                raw: true

            });

        const existingSet =
            new Set(
                existing.map(x => x.number)
            );

        // VALIDACION
        const uniqueExisting =
            new Set(existing.map(x => x.number));

        if (uniqueExisting.size !== currentTickets) {

            throw new Error(
                "La BD ya tiene tickets duplicados."
            );

        }

        console.log(
            "Codigos existentes:",
            existingSet.size
        );

        // ==========================================
        // OBTENER SOLO LOS CODIGOS NUEVOS
        // ==========================================

        const newCodes = [];

        for (const code of newUniverse) {

            if (!existingSet.has(code)) {

                newCodes.push(code);

            }

        }

        console.log("");

        console.log(
            "Codigos nuevos encontrados:",
            newCodes.length
        );

        const uniqueCodes = new Set(newCodes);

        if (uniqueCodes.size !== newCodes.length) {

            throw new Error(
                "Existen códigos duplicados en newCodes."
            );

        }

        console.log("✔ newCodes sin duplicados.");

        if (newCodes.length !== extraTickets) {

            throw new Error(

                `Se esperaban ${extraTickets} codigos nuevos y aparecieron ${newCodes.length}`

            );

        }

        // ==========================================
        // SHUFFLE SOLO DE LOS NUEVOS
        // ==========================================

        shuffleArray(newCodes);
        shuffleArray(newCodes);
        shuffleArray(newCodes);

        console.log("");

        console.log("Shuffle realizado.");

        console.log(
            "Primer codigo:",
            newCodes[0]
        );

        console.log(
            "Ultimo codigo:",
            newCodes.at(-1)
        );

        // ==========================================
        // PREVIEW
        // ==========================================

        console.log("");

        console.log("Primeros 25 codigos:");

        console.table(newCodes.slice(0, 25));

        console.log("");

        console.log("Ultimos 25 codigos:");

        console.table(newCodes.slice(-25));

        // ==========================================
        // REPARTIR
        // ==========================================

        const raffleNumbers = [];

        let idx = 0;

        const now = new Date();

        for (const user of USERS) {

            console.log("");
            console.log("--------------------------------------");
            console.log(user.name);
            console.log("--------------------------------------");

            for (let i = 0; i < user.tickets; i++) {

                raffleNumbers.push({

                    number: newCodes[idx++],

                    code: user.code,

                    dni: user.dni,

                    email: user.email,

                    name: user.name,

                    userId: user.userId,

                    eventId: EVENT_ID,

                    ticketIndex: null,

                    createdAt: now,

                    updatedAt: now

                });

            }

        }


        console.log("");
        console.log("========================================");
        console.log("RESUMEN");
        console.log("========================================");

        console.log(
            "Total registros preparados:",
            raffleNumbers.length
        );

        if (raffleNumbers.length !== extraTickets) {

            throw new Error(
                "Cantidad incorrecta de registros preparados."
            );

        }

        // ==========================================
        // VALIDAR DUPLICADOS EN LOS NUEVOS
        // ==========================================

        const duplicated = raffleNumbers
            .map(x => x.number)
            .filter((item, index, arr) =>
                arr.indexOf(item) !== index
            );

        if (duplicated.length > 0) {

            throw new Error(
                "Existen tickets duplicados: " +
                duplicated.join(", ")
            );

        }

        console.log("✔ Sin duplicados internos.");

        // ==========================================
        // VALIDAR CONTRA LA BASE
        // ==========================================

        const collision = raffleNumbers.filter(
            x => existingSet.has(x.number)
        );

        if (collision.length > 0) {

            console.log(collision);

            throw new Error(
                "Existen tickets repetidos con la BD."
            );

        }

        console.log("✔ No existen colisiones con la BD.");

        // ==========================================
        // PREVIEW
        // ==========================================

        console.log("");

        console.log("Primeros 20 registros:");

        console.table(
            raffleNumbers.slice(0, 20).map(x => ({

                ticket: x.number,

                nombre: x.name,

                dni: x.dni

            }))
        );

        console.log("");

        console.log("Últimos 20 registros:");

        console.table(
            raffleNumbers.slice(-20).map(x => ({

                ticket: x.number,

                nombre: x.name,

                dni: x.dni

            }))
        );

        console.log("");

        console.log("Todo listo para insertar...");

        // ==========================================
        // TRANSACCION
        // ==========================================

        const transaction =
            await sequelize.transaction();

        try {

            console.log("");
            console.log("========================================");
            console.log("INSERTANDO...");
            console.log("========================================");

            await RaffleNumber.bulkCreate(

                raffleNumbers,

                {
                    transaction
                }

            );

            // ------------------------------------------

            const finalCount =
                await RaffleNumber.count({

                    where: {
                        eventId: EVENT_ID
                    },

                    transaction

                });

            console.log("");

            console.log(
                "Total final en BD:",
                finalCount
            );

            if (finalCount !== totalTickets) {

                throw new Error(
                    `Se esperaban ${totalTickets} registros y existen ${finalCount}`
                );

            }

            // ------------------------------------------

            await transaction.commit();

            console.log("");
            console.log("========================================");
            console.log("PROCESO FINALIZADO");
            console.log("========================================");

            console.log(
                "Tickets anteriores :",
                currentTickets
            );

            console.log(
                "Tickets agregados :",
                raffleNumbers.length
            );

            console.log(
                "Tickets finales :",
                finalCount
            );

            console.log("");

            console.log("Resumen por usuario");

            USERS.forEach(u => {

                console.log(
                    `${u.name} -> ${u.tickets} tickets`
                );

            });

            console.log("");
            console.log("✔ Todo finalizó correctamente.");

        }

        catch (error) {

            console.log("");
            console.log("========================================");
            console.log("ERROR");
            console.log("========================================");

            console.error(error);

            await transaction.rollback();

            console.log("");
            console.log("ROLLBACK realizado.");

        }

    }

    catch (error) {

        console.error("");

        console.error("========================================");
        console.error("ERROR GENERAL");
        console.error("========================================");

        console.error(error);

    }

})();