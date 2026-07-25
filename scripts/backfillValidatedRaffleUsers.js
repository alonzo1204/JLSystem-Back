const readline = require("readline");
const path = require("path");

const ExcelJS = require("exceljs");

const User = require("../models/user");
const Event = require("../models/event");
const RaffleNumber = require("../models/RaffleNumber");

const {
    generateRaffleBlockForEvent,
    assignAvailableTicketsToUser,
} = require("../controllers/raffleNumber.controller");


// ======================================================
// CONFIGURACIÓN DEL POOL
// ======================================================
//
// Debe coincidir con raffleNumber.controller.js
//
// 76 + 38 + 24 + 18 + 14 + 10 + 6 + 4 + 2
// = 192 vueltas
//
// 192 × 52 = 9984
//
// ======================================================

// ======================================================
// CONFIGURACIÓN DEL POOL
// ======================================================
//
// Debe coincidir con raffleNumber.controller.js
//
// Primer bloque:
// 76 ciclos × 52 = 3952 tickets
//
// Expansiones:
// dinámicas en ciclos completos de 52
//
// Máximo:
// 192 ciclos × 52 = 9984 tickets
//
// ======================================================

const MAX_PREFIXES = 52;

const INITIAL_POOL_ROUNDS = 76;

const INITIAL_POOL_SIZE =
    INITIAL_POOL_ROUNDS *
    MAX_PREFIXES; // 3952


const RAFFLE_MAX_ROUNDS = 192;


const RAFFLE_MAX_CAPACITY =
    RAFFLE_MAX_ROUNDS *
    MAX_PREFIXES; // 9984

// ======================================================
// READLINE
// ======================================================

const rl =
    readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });


function ask(question) {

    return new Promise(
        (resolve) => {

            rl.question(
                question,
                (answer) => {

                    resolve(
                        String(
                            answer || ""
                        ).trim()
                    );
                }
            );
        }
    );
}


// ======================================================
// HELPERS
// ======================================================

function formatNumber(value) {

    return Number(
        value || 0
    ).toLocaleString(
        "es-PE"
    );
}


function sumTickets(users) {

    return users.reduce(
        (total, user) =>
            total +
            Number(
                user.ticketsBought || 0
            ),
        0
    );
}


// ======================================================
// OBTENER INFORMACIÓN DEL ÚLTIMO TICKET GENERADO
// ======================================================

async function getLastGeneratedTicket(
    eventId
) {

    const lastTicket =
        await RaffleNumber.findOne({
            where: {
                eventId,
            },

            attributes: [
                "number",
                "sequence",
                "prefixIndex",
                "suffix",
                "blockNumber",
            ],

            order: [
                [
                    "sequence",
                    "DESC",
                ],
            ],
        });


    if (!lastTicket) {

        return null;
    }


    /*
     * number ya contiene algo como:
     *
     * XX76
     * AA114
     * etc.
     *
     * Extraemos el prefijo solamente
     * para mostrarlo cómodamente.
     */

    const match =
        String(
            lastTicket.number
        ).match(
            /^([A-ZÑ]+)(\d+)$/i
        );


    return {

        number:
            lastTicket.number,

        sequence:
            Number(
                lastTicket.sequence || 0
            ),

        prefix:
            match
                ? match[1]
                : null,

        suffix:
            Number(
                lastTicket.suffix ||
                (
                    match
                        ? match[2]
                        : 0
                )
            ),

        prefixIndex:
            lastTicket.prefixIndex,

        blockNumber:
            lastTicket.blockNumber,
    };
}


// ======================================================
// GENERAR EXCEL FINAL
// ======================================================
//
// Replica la estructura de:
//
// exportSortedRaffleNumbersExcel()
//
// HOJA 1:
// Tickets Ordenados
//
// HOJA 2:
// Resumen por DNI
//
// ======================================================

// ======================================================
// GENERAR EXCEL FINAL
// ======================================================
//
// HOJA 1:
// Tickets Asignados
//
// HOJA 2:
// Tickets No Asignados
//
// HOJA 3:
// Resumen por DNI
//
// ======================================================

async function generateFinalExcel(
    event
) {
    const eventId =
        event.id;


    console.log("");
    console.log(
        "Generando Excel final..."
    );


    // ====================================================
    // 1. OBTENER TICKETS ASIGNADOS
    // ====================================================

    const assignedNumbers =
        await RaffleNumber.findAll({
            where: {
                eventId,

                status:
                    "ASSIGNED",
            },

            attributes: [
                "number",
                "code",
                "dni",
                "email",
                "name",

                "sequence",
                "prefixIndex",
                "suffix",
                "blockNumber",

                "status",

                "assignmentId",
                "userId",
                "ticketIndex",
                "assignedAt",
            ],
        });


    // ====================================================
    // 2. OBTENER TICKETS NO ASIGNADOS
    // ====================================================

    const availableNumbers =
        await RaffleNumber.findAll({
            where: {
                eventId,

                status:
                    "AVAILABLE",
            },

            attributes: [
                "number",

                "sequence",
                "prefixIndex",
                "suffix",
                "blockNumber",

                "status",

                "createdAt",
            ],
        });


    // ====================================================
    // 3. ORDENAR
    // ====================================================

    const sortedAssigned =
        [...assignedNumbers].sort(
            (a, b) =>
                Number(
                    a.sequence || 0
                ) -
                Number(
                    b.sequence || 0
                )
        );


    const sortedAvailable =
        [...availableNumbers].sort(
            (a, b) =>
                Number(
                    a.sequence || 0
                ) -
                Number(
                    b.sequence || 0
                )
        );


    // ====================================================
    // 4. WORKBOOK
    // ====================================================

    const workbook =
        new ExcelJS.Workbook();


    workbook.creator =
        "JL Voz Pásala";

    workbook.created =
        new Date();


    // ====================================================
    // HOJA 1
    // TICKETS ASIGNADOS
    // ====================================================

    const assignedSheet =
        workbook.addWorksheet(
            "Tickets Asignados"
        );


    assignedSheet.columns = [

        {
            header:
                "Número",

            key:
                "number",

            width:
                12,
        },

        {
            header:
                "Código",

            key:
                "code",

            width:
                12,
        },

        {
            header:
                "DNI",

            key:
                "dni",

            width:
                15,
        },

        {
            header:
                "Nombre",

            key:
                "name",

            width:
                30,
        },

        {
            header:
                "Email",

            key:
                "email",

            width:
                35,
        },

        {
            header:
                "Transaction/User ID",

            key:
                "userId",

            width:
                20,
        },

        {
            header:
                "Ticket Index",

            key:
                "ticketIndex",

            width:
                15,
        },

        {
            header:
                "Sequence",

            key:
                "sequence",

            width:
                12,
        },

        {
            header:
                "Prefix Index",

            key:
                "prefixIndex",

            width:
                15,
        },

        {
            header:
                "Suffix",

            key:
                "suffix",

            width:
                12,
        },

        {
            header:
                "Bloque",

            key:
                "blockNumber",

            width:
                12,
        },

        {
            header:
                "Assignment ID",

            key:
                "assignmentId",

            width:
                40,
        },

        {
            header:
                "Fecha asignación",

            key:
                "assignedAt",

            width:
                24,
        },

        {
            header:
                "Estado",

            key:
                "status",

            width:
                15,
        },
    ];


    for (
        const ticket of
        sortedAssigned
    ) {
        assignedSheet.addRow({

            number:
                ticket.number,

            code:
                ticket.code,

            dni:
                ticket.dni,

            name:
                ticket.name,

            email:
                ticket.email,

            userId:
                ticket.userId,

            ticketIndex:
                ticket.ticketIndex,

            sequence:
                ticket.sequence,

            prefixIndex:
                ticket.prefixIndex,

            suffix:
                ticket.suffix,

            blockNumber:
                ticket.blockNumber,

            assignmentId:
                ticket.assignmentId,

            assignedAt:
                ticket.assignedAt,

            status:
                ticket.status,
        });
    }


    assignedSheet
        .getRow(1)
        .font = {
        bold: true,
    };


    assignedSheet.views = [
        {
            state:
                "frozen",

            ySplit:
                1,
        },
    ];


    assignedSheet.autoFilter = {
        from:
            "A1",

        to:
            "N1",
    };


    // ====================================================
    // HOJA 2
    // TICKETS NO ASIGNADOS
    // ====================================================

    const availableSheet =
        workbook.addWorksheet(
            "Tickets No Asignados"
        );


    availableSheet.columns = [

        {
            header:
                "Número",

            key:
                "number",

            width:
                12,
        },

        {
            header:
                "Sequence",

            key:
                "sequence",

            width:
                12,
        },

        {
            header:
                "Prefix Index",

            key:
                "prefixIndex",

            width:
                15,
        },

        {
            header:
                "Suffix",

            key:
                "suffix",

            width:
                12,
        },

        {
            header:
                "Bloque",

            key:
                "blockNumber",

            width:
                12,
        },

        {
            header:
                "Estado",

            key:
                "status",

            width:
                15,
        },

        {
            header:
                "Fecha generación",

            key:
                "createdAt",

            width:
                24,
        },
    ];


    for (
        const ticket of
        sortedAvailable
    ) {
        availableSheet.addRow({

            number:
                ticket.number,

            sequence:
                ticket.sequence,

            prefixIndex:
                ticket.prefixIndex,

            suffix:
                ticket.suffix,

            blockNumber:
                ticket.blockNumber,

            status:
                ticket.status,

            createdAt:
                ticket.createdAt,
        });
    }


    availableSheet
        .getRow(1)
        .font = {
        bold: true,
    };


    availableSheet.views = [
        {
            state:
                "frozen",

            ySplit:
                1,
        },
    ];


    availableSheet.autoFilter = {
        from:
            "A1",

        to:
            "G1",
    };


    // ====================================================
    // HOJA 3
    // RESUMEN POR DNI
    // ====================================================

    const resumenSheet =
        workbook.addWorksheet(
            "Resumen por DNI"
        );


    resumenSheet.columns = [

        {
            header:
                "DNI",

            key:
                "dni",

            width:
                15,
        },

        {
            header:
                "Email",

            key:
                "email",

            width:
                35,
        },

        {
            header:
                "Nombre",

            key:
                "name",

            width:
                30,
        },

        {
            header:
                "Cantidad de Tickets",

            key:
                "cantidad",

            width:
                22,
        },

        {
            header:
                "Tickets",

            key:
                "tickets",

            width:
                100,
        },
    ];


    const resumenMap =
        new Map();


    for (
        const ticket of
        sortedAssigned
    ) {

        const dni =
            ticket.dni;


        if (!dni) {
            continue;
        }


        if (
            !resumenMap.has(
                dni
            )
        ) {

            resumenMap.set(
                dni,
                {
                    dni,

                    email:
                        ticket.email,

                    name:
                        ticket.name,

                    tickets: [
                        ticket.number,
                    ],
                }
            );

        } else {

            const current =
                resumenMap.get(
                    dni
                );


            if (
                !current.email &&
                ticket.email
            ) {
                current.email =
                    ticket.email;
            }


            if (
                !current.name &&
                ticket.name
            ) {
                current.name =
                    ticket.name;
            }


            current.tickets.push(
                ticket.number
            );
        }
    }


    for (
        const resumen of
        resumenMap.values()
    ) {

        resumenSheet.addRow({

            dni:
                resumen.dni,

            email:
                resumen.email,

            name:
                resumen.name,

            cantidad:
                resumen
                    .tickets
                    .length,

            tickets:
                resumen
                    .tickets
                    .join(", "),
        });
    }


    resumenSheet
        .getRow(1)
        .font = {
        bold: true,
    };


    resumenSheet.views = [
        {
            state:
                "frozen",

            ySplit:
                1,
        },
    ];


    resumenSheet.autoFilter = {
        from:
            "A1",

        to:
            "E1",
    };


    // ====================================================
    // 5. GUARDAR
    // ====================================================

    const fileName =
        `reporte_tickets_evento_${eventId}.xlsx`;


    const outputPath =
        path.join(
            process.cwd(),
            fileName
        );


    await workbook.xlsx.writeFile(
        outputPath
    );


    return {

        outputPath,

        fileName,

        assignedTickets:
            sortedAssigned.length,

        availableTickets:
            sortedAvailable.length,

        totalGenerated:
            sortedAssigned.length +
            sortedAvailable.length,

        totalDni:
            resumenMap.size,
    };
}


// ======================================================
// MAIN
// ======================================================

async function main() {

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " BACKFILL DE TICKETS - EVENTO EXISTENTE"
    );
    console.log(
        "=================================================="
    );
    console.log("");


    // ====================================================
    // 1. SOLICITAR EVENT ID
    // ====================================================

    const eventIdInput =
        await ask(
            "Ingrese el ID del evento: "
        );


    const eventId =
        Number(
            eventIdInput
        );


    if (
        !Number.isInteger(
            eventId
        ) ||
        eventId <= 0
    ) {

        throw new Error(
            "El eventId ingresado no es válido."
        );
    }


    console.log("");
    console.log(
        `Buscando evento ID ${eventId}...`
    );
    console.log("");


    // ====================================================
    // 2. BUSCAR EVENTO
    // ====================================================

    const event =
        await Event.findByPk(
            eventId
        );


    if (!event) {

        throw new Error(
            `No existe un evento con ID ${eventId}.`
        );
    }


    if (
        event.raffleMode !==
        "INCREMENTAL_POOL"
    ) {

        throw new Error(
            `El evento utiliza ${event.raffleMode}. Debe utilizar INCREMENTAL_POOL.`
        );
    }


    // ====================================================
    // 3. TODAS LAS TRANSACCIONES
    // ====================================================

    const allUsers =
        await User.findAll({
            where: {
                eventId,
            },

            attributes: [

                "id",

                "dni",

                "firstName",

                "lastName",

                "email",

                "status",

                "ticketsBought",

                "createdAt",
            ],

            order: [
                [
                    "id",
                    "ASC",
                ],
            ],
        });


    // ====================================================
    // 4. CLASIFICAR
    // ====================================================

    const validatedUsers =
        allUsers.filter(
            user =>
                user.status ===
                true
        );


    const notValidatedUsers =
        allUsers.filter(
            user =>
                user.status !==
                true
        );


    // ====================================================
    // 5. TRANSACCIONES
    // ====================================================

    const totalTransactions =
        allUsers.length;


    const totalValidatedTransactions =
        validatedUsers.length;


    const totalNotValidatedTransactions =
        notValidatedUsers.length;


    // ====================================================
    // 6. TICKETS
    // ====================================================

    const totalTicketsAll =
        sumTickets(
            allUsers
        );


    const totalTicketsValidated =
        sumTickets(
            validatedUsers
        );


    const totalTicketsNotValidated =
        sumTickets(
            notValidatedUsers
        );


    // ====================================================
    // 7. ESTADO POOL
    // ====================================================

    const [
        totalStoredBefore,
        totalAssignedBefore,
        totalAvailableBefore,
        totalVoidBefore,
    ] =
        await Promise.all([

            RaffleNumber.count({
                where: {
                    eventId,
                },
            }),

            RaffleNumber.count({
                where: {

                    eventId,

                    status:
                        "ASSIGNED",
                },
            }),

            RaffleNumber.count({
                where: {

                    eventId,

                    status:
                        "AVAILABLE",
                },
            }),

            RaffleNumber.count({
                where: {

                    eventId,

                    status:
                        "VOID",
                },
            }),
        ]);


    // ====================================================
    // 8. ANALIZAR BACKFILL
    // ====================================================

    const pendingUsers =
        [];


    const inconsistentUsers =
        [];


    let transactionsAlreadyComplete =
        0;


    let transactionsPendingAssignment =
        0;


    let transactionsWithPartialAssignment =
        0;


    let validatedTransactionsWithoutTickets =
        0;


    let ticketsAlreadyAssignedToValidatedTransactions =
        0;


    let ticketsPendingAssignment =
        0;


    for (
        const user of
        validatedUsers
    ) {

        const expected =
            Number(
                user.ticketsBought || 0
            );


        // ================================================
        // SIN TICKETS
        // ================================================

        if (
            !Number.isInteger(
                expected
            ) ||
            expected <= 0
        ) {

            validatedTransactionsWithoutTickets++;

            continue;
        }


        // ================================================
        // CUÁNTOS TIENE
        // ================================================

        const existingAssigned =
            await RaffleNumber.count({
                where: {

                    eventId,

                    userId:
                        user.id,

                    status:
                        "ASSIGNED",
                },
            });


        ticketsAlreadyAssignedToValidatedTransactions +=
            existingAssigned;


        // ================================================
        // COMPLETO
        // ================================================

        if (
            existingAssigned ===
            expected
        ) {

            transactionsAlreadyComplete++;

            continue;
        }


        // ================================================
        // PENDIENTE COMPLETO
        // ================================================

        if (
            existingAssigned ===
            0
        ) {

            transactionsPendingAssignment++;

            ticketsPendingAssignment +=
                expected;


            pendingUsers.push({

                user,

                expected,
            });


            continue;
        }


        // ================================================
        // PARCIAL / INCONSISTENTE
        // ================================================

        transactionsWithPartialAssignment++;


        inconsistentUsers.push({

            userId:
                user.id,

            dni:
                user.dni,

            expected,

            assigned:
                existingAssigned,

            missing:
                expected -
                existingAssigned,
        });
    }


    // ====================================================
    // 9. EVENTO
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " EVENTO SELECCIONADO"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `ID:                           ${event.id}`
    );


    console.log(
        `Nombre:                       ${event.name}`
    );


    console.log(
        `Modo:                         ${event.raffleMode}`
    );


    console.log(
        `Estado rifa:                  ${event.raffleStatus}`
    );


    console.log(
        `Capacidad actual POOL:        ${formatNumber(event.raffleCurrentCapacity)}`
    );


    console.log(
        `Capacidad máxima POOL:        ${formatNumber(RAFFLE_MAX_CAPACITY)}`
    );


    // ====================================================
    // 10. TRANSACCIONES
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " TRANSACCIONES"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Total transacciones:          ${formatNumber(totalTransactions)}`
    );


    console.log(
        `Transacciones validadas:      ${formatNumber(totalValidatedTransactions)}`
    );


    console.log(
        `Transacciones no validadas:   ${formatNumber(totalNotValidatedTransactions)}`
    );


    // ====================================================
    // 11. TICKETS / CUPOS
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " TICKETS / CUPOS"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Total tickets:                ${formatNumber(totalTicketsAll)}`
    );


    console.log(
        `Tickets VALIDADOS:            ${formatNumber(totalTicketsValidated)}`
    );


    console.log(
        `Tickets NO VALIDADOS:         ${formatNumber(totalTicketsNotValidated)}`
    );


    console.log("");
    console.log(
        `Comprobación:                  ${formatNumber(totalTicketsValidated)} + ${formatNumber(totalTicketsNotValidated)} = ${formatNumber(
            totalTicketsValidated +
            totalTicketsNotValidated
        )}`
    );


    // ====================================================
    // 12. POOL ACTUAL
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " ESTADO ACTUAL DEL POOL"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Tickets generados físicamente:${formatNumber(totalStoredBefore)}`
    );


    console.log(
        `ASSIGNED:                     ${formatNumber(totalAssignedBefore)}`
    );


    console.log(
        `AVAILABLE:                    ${formatNumber(totalAvailableBefore)}`
    );


    console.log(
        `VOID:                         ${formatNumber(totalVoidBefore)}`
    );


    console.log(
        `Aún no generados hasta 9984:  ${formatNumber(
            Math.max(
                RAFFLE_MAX_CAPACITY -
                totalStoredBefore,
                0
            )
        )}`
    );


    // ====================================================
    // 13. BACKFILL
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " ESTADO DEL BACKFILL"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Ya completas:                 ${formatNumber(transactionsAlreadyComplete)}`
    );


    console.log(
        `Pendientes de asignación:     ${formatNumber(transactionsPendingAssignment)}`
    );


    console.log(
        `Validadas sin ticketsBought:  ${formatNumber(validatedTransactionsWithoutTickets)}`
    );


    console.log(
        `Asignaciones parciales:       ${formatNumber(transactionsWithPartialAssignment)}`
    );


    console.log("");
    console.log(
        `Tickets validados totales:    ${formatNumber(totalTicketsValidated)}`
    );


    console.log(
        `Tickets ya asignados:         ${formatNumber(ticketsAlreadyAssignedToValidatedTransactions)}`
    );


    console.log(
        `Tickets pendientes asignar:   ${formatNumber(ticketsPendingAssignment)}`
    );


    // ====================================================
    // 14. INCONSISTENCIAS
    // ====================================================

    if (
        inconsistentUsers.length >
        0
    ) {

        console.log("");
        console.log(
            "=================================================="
        );
        console.log(
            " ADVERTENCIA - ASIGNACIONES PARCIALES"
        );
        console.log(
            "=================================================="
        );


        const preview =
            inconsistentUsers.slice(
                0,
                20
            );


        for (
            const item of
            preview
        ) {

            console.log(
                `User ${item.userId} | DNI ${item.dni} | esperado ${item.expected} | asignado ${item.assigned} | faltan ${item.missing}`
            );
        }


        if (
            inconsistentUsers.length >
            preview.length
        ) {

            console.log(
                `... y ${formatNumber(
                    inconsistentUsers.length -
                    preview.length
                )} más.`
            );
        }


        console.log("");
        console.log(
            "Estas transacciones NO serán modificadas automáticamente."
        );
    }


    // ====================================================
    // 15. SIN PENDIENTES
    // ====================================================

    if (
        pendingUsers.length ===
        0
    ) {

        console.log("");
        console.log(
            "No existen transacciones validadas pendientes de asignación."
        );


        /*
         * Aunque no haya backfill pendiente,
         * podemos igualmente generar el Excel
         * con las asignaciones existentes.
         */

        if (
            totalAssignedBefore >
            0
        ) {

            const excelResult =
                await generateFinalExcel(
                    event
                );


            console.log("");
            console.log(
                `Excel generado: ${excelResult.outputPath}`
            );
        }


        return;
    }


    // ====================================================
    // 16. PREVISUALIZACIÓN
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " PREVISUALIZACIÓN DE LA OPERACIÓN"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Transacciones a procesar:     ${formatNumber(pendingUsers.length)}`
    );


    console.log(
        `Tickets a asignar:            ${formatNumber(ticketsPendingAssignment)}`
    );


    console.log("");
    console.log(
        `Transacciones NO validadas:   ${formatNumber(totalNotValidatedTransactions)}`
    );


    console.log(
        `Tickets NO validados:         ${formatNumber(totalTicketsNotValidated)}`
    );


    console.log("");
    console.log(
        "LAS TRANSACCIONES Y TICKETS NO VALIDADOS NO SERÁN MODIFICADOS."
    );


    console.log("");
    console.log(
        "HASTA ESTE MOMENTO NO SE HA MODIFICADO LA BASE DE DATOS."
    );


    // ====================================================
    // 17. CONFIRMACIÓN
    // ====================================================

    const confirmation =
        await ask(
            "\nEscriba CONFIRMAR para generar y asignar los tickets: "
        );


    if (
        confirmation.toUpperCase() !==
        "CONFIRMAR"
    ) {

        console.log("");
        console.log(
            "Operación cancelada."
        );

        console.log(
            "No se realizó ningún cambio."
        );

        return;
    }


    // ====================================================
    // 18. INICIAR
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " GENERACIÓN Y ASIGNACIÓN"
    );
    console.log(
        "=================================================="
    );
    console.log("");


    // ====================================================
    // 19. GENERAR PRIMER BLOQUE SI NO EXISTE
    // ====================================================

    const raffleCountBeforeAssignment =
        await RaffleNumber.count({
            where: {
                eventId,
            },
        });


    if (
        raffleCountBeforeAssignment ===
        0
    ) {

        console.log(
            "El evento todavía no tiene pool."
        );


        console.log(
            "Generando primer bloque..."
        );


        const initialBlock =
            await generateRaffleBlockForEvent(
                eventId
            );


        console.log("");
        console.log(
            "Primer bloque generado correctamente."
        );


        console.log(
            `Bloque:                       ${initialBlock.blockNumber}`
        );


        console.log(
            `Vueltas:                      ${initialBlock.rounds}`
        );


        console.log(
            `Tickets generados:            ${formatNumber(initialBlock.generatedCount)}`
        );


        console.log(
            `Primer número:                ${initialBlock.firstNumber}`
        );


        console.log(
            `Último número:                ${initialBlock.lastNumber}`
        );


        console.log(
            `Capacidad actual:             ${formatNumber(initialBlock.currentCapacity)}`
        );


        console.log("");
    }


    // ====================================================
    // 20. CONTADORES
    // ====================================================

    let processed =
        0;


    let successful =
        0;


    let skipped =
        0;


    let errors =
        0;


    let assignedNow =
        0;


    const executionErrors =
        [];


    // ====================================================
    // 21. ASIGNAR
    // ====================================================

    for (
        const item of
        pendingUsers
    ) {

        processed++;


        const user =
            item.user;


        const expected =
            item.expected;


        console.log(
            `[${processed}/${pendingUsers.length}] User ${user.id} | DNI ${user.dni} | ${expected} ticket(s)`
        );


        try {

            // ================================================
            // VOLVER A LEER USER
            // ================================================

            const freshUser =
                await User.findByPk(
                    user.id
                );


            if (!freshUser) {

                skipped++;

                console.log(
                    "  SKIP: la transacción ya no existe."
                );

                continue;
            }


            // ================================================
            // SIGUE VALIDADO?
            // ================================================

            if (
                freshUser.status !==
                true
            ) {

                skipped++;

                console.log(
                    "  SKIP: la transacción ya no está validada."
                );

                continue;
            }


            const freshExpected =
                Number(
                    freshUser.ticketsBought ||
                    0
                );


            if (
                !Number.isInteger(
                    freshExpected
                ) ||
                freshExpected <= 0
            ) {

                skipped++;

                console.log(
                    "  SKIP: ticketsBought es 0 o inválido."
                );

                continue;
            }


            // ================================================
            // REVALIDAR ASIGNACIONES
            // ================================================

            const assignedImmediatelyBefore =
                await RaffleNumber.count({
                    where: {

                        eventId,

                        userId:
                            freshUser.id,

                        status:
                            "ASSIGNED",
                    },
                });


            if (
                assignedImmediatelyBefore ===
                freshExpected
            ) {

                skipped++;

                console.log(
                    `  SKIP: ya tiene ${freshExpected}/${freshExpected}`
                );

                continue;
            }


            if (
                assignedImmediatelyBefore >
                0
            ) {

                skipped++;

                console.log(
                    `  SKIP INCONSISTENTE: tiene ${assignedImmediatelyBefore}/${freshExpected}`
                );

                continue;
            }


            // ================================================
            // ASIGNAR
            // ================================================

            const result =
                await assignAvailableTicketsToUser(
                    freshUser,
                    freshExpected
                );


            if (
                result.skipped
            ) {

                skipped++;

                console.log(
                    `  SKIP: ${result.reason}`
                );

                continue;
            }


            successful++;


            assignedNow +=
                result.assignedCount;


            console.log(
                `  OK: ${result.assignedCount} ticket(s) asignado(s)`
            );

        } catch (error) {

            errors++;


            executionErrors.push({

                userId:
                    user.id,

                dni:
                    user.dni,

                tickets:
                    expected,

                error:
                    error.message,
            });


            console.error(
                `  ERROR: ${error.message}`
            );
        }
    }


    // ====================================================
    // 22. ESTADO FINAL DEL POOL
    // ====================================================

    const [
        finalStored,
        finalAssigned,
        finalAvailable,
        finalVoid,
    ] =
        await Promise.all([

            RaffleNumber.count({
                where: {
                    eventId,
                },
            }),

            RaffleNumber.count({
                where: {

                    eventId,

                    status:
                        "ASSIGNED",
                },
            }),

            RaffleNumber.count({
                where: {

                    eventId,

                    status:
                        "AVAILABLE",
                },
            }),

            RaffleNumber.count({
                where: {

                    eventId,

                    status:
                        "VOID",
                },
            }),
        ]);


    // ====================================================
    // 23. ÚLTIMO TICKET GENERADO
    // ====================================================

    const lastGenerated =
        await getLastGeneratedTicket(
            eventId
        );


    // ====================================================
    // 24. CUÁNTOS TODAVÍA NO FUERON GENERADOS
    // ====================================================

    const ticketsNotGenerated =
        Math.max(
            RAFFLE_MAX_CAPACITY -
            finalStored,
            0
        );


    // ====================================================
    // 25. USERS ACTUALES
    // ====================================================

    const finalUsers =
        await User.findAll({
            where: {
                eventId,
            },

            attributes: [
                "status",
                "ticketsBought",
            ],
        });


    const finalValidatedUsers =
        finalUsers.filter(
            user =>
                user.status === true
        );


    const finalNotValidatedUsers =
        finalUsers.filter(
            user =>
                user.status !==
                true
        );


    const finalTicketsValidated =
        sumTickets(
            finalValidatedUsers
        );


    const finalTicketsNotValidated =
        sumTickets(
            finalNotValidatedUsers
        );


    // ====================================================
    // 26. RESUMEN FINAL
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " BACKFILL FINALIZADO"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Transacciones procesadas:     ${formatNumber(processed)}`
    );


    console.log(
        `Asignadas correctamente:      ${formatNumber(successful)}`
    );


    console.log(
        `Omitidas:                     ${formatNumber(skipped)}`
    );


    console.log(
        `Errores:                      ${formatNumber(errors)}`
    );


    console.log(
        `Tickets asignados ahora:      ${formatNumber(assignedNow)}`
    );


    // ====================================================
    // 27. RESUMEN FINAL POOL
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " RESUMEN FINAL DEL POOL"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Tickets generados:            ${formatNumber(finalStored)}`
    );


    console.log(
        `Tickets ASSIGNED:             ${formatNumber(finalAssigned)}`
    );


    console.log(
        `Tickets AVAILABLE:            ${formatNumber(finalAvailable)}`
    );


    console.log(
        `Tickets VOID:                 ${formatNumber(finalVoid)}`
    );


    console.log(
        `Capacidad máxima:             ${formatNumber(RAFFLE_MAX_CAPACITY)}`
    );


    console.log(
        `Tickets aún NO generados:     ${formatNumber(ticketsNotGenerated)}`
    );


    if (
        lastGenerated
    ) {

        console.log("");
        console.log(
            `Último ticket generado:       ${lastGenerated.number}`
        );


        console.log(
            `Último prefijo:               ${lastGenerated.prefix}`
        );


        console.log(
            `Último sufijo:                ${lastGenerated.suffix}`
        );


        console.log(
            `Última sequence:              ${formatNumber(lastGenerated.sequence)}`
        );


        console.log(
            `Último bloque generado:       ${lastGenerated.blockNumber}`
        );

    } else {

        console.log(
            "No existen tickets generados."
        );
    }


    // ====================================================
    // 28. ESTADO TICKETS USERS
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " TICKETS DEL EVENTO"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Tickets transacciones validadas:     ${formatNumber(finalTicketsValidated)}`
    );


    console.log(
        `Tickets transacciones NO validadas:  ${formatNumber(finalTicketsNotValidated)}`
    );


    // ====================================================
    // 29. VALIDACIÓN IMPORTANTE
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " VALIDACIÓN"
    );
    console.log(
        "=================================================="
    );


    console.log(
        `Tickets validados en Users:   ${formatNumber(finalTicketsValidated)}`
    );


    console.log(
        `Tickets ASSIGNED en pool:     ${formatNumber(finalAssigned)}`
    );


    if (
        finalTicketsValidated ===
        finalAssigned
    ) {

        console.log(
            "RESULTADO:                    OK - COINCIDEN"
        );

    } else {

        console.log(
            `RESULTADO:                    ADVERTENCIA - diferencia ${formatNumber(
                finalTicketsValidated -
                finalAssigned
            )}`
        );
    }


    // ====================================================
    // 30. ERRORES
    // ====================================================

    if (
        executionErrors.length >
        0
    ) {

        console.log("");
        console.log(
            "=================================================="
        );
        console.log(
            " ERRORES DURANTE LA EJECUCIÓN"
        );
        console.log(
            "=================================================="
        );


        const preview =
            executionErrors.slice(
                0,
                20
            );


        for (
            const item of
            preview
        ) {

            console.log(
                `User ${item.userId} | DNI ${item.dni} | tickets ${item.tickets} | ${item.error}`
            );
        }


        if (
            executionErrors.length >
            preview.length
        ) {

            console.log(
                `... y ${formatNumber(
                    executionErrors.length -
                    preview.length
                )} errores más.`
            );
        }
    }


    // ====================================================
    // 31. GENERAR EXCEL FINAL
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " GENERANDO REPORTE EXCEL"
    );
    console.log(
        "=================================================="
    );


    try {

        const excelResult =
            await generateFinalExcel(
                event
            );


        console.log(
            `Tickets ASSIGNED exportados:    ${formatNumber(excelResult.assignedTickets)}`
        );

        console.log(
            `Tickets AVAILABLE exportados:   ${formatNumber(excelResult.availableTickets)}`
        );

        console.log(
            `Total tickets exportados:       ${formatNumber(excelResult.totalGenerated)}`
        );

        console.log(
            `DNI participantes:           ${formatNumber(excelResult.totalDni)}`
        );


        console.log(
            `Archivo:                     ${excelResult.fileName}`
        );


        console.log(
            `Ruta:                        ${excelResult.outputPath}`
        );

    } catch (excelError) {

        /*
         * El backfill YA terminó.
         *
         * Un error generando Excel no debe
         * revertir las asignaciones.
         */

        console.error("");
        console.error(
            "ERROR GENERANDO EXCEL:"
        );


        console.error(
            excelError.message
        );
    }


    // ====================================================
    // 32. FINAL
    // ====================================================

    console.log("");
    console.log(
        "=================================================="
    );
    console.log(
        " PROCESO TERMINADO"
    );
    console.log(
        "=================================================="
    );


    console.log("");
    console.log(
        "Las transacciones NO VALIDADAS permanecieron intactas."
    );


    console.log(
        "Cuando posteriormente sean validadas,"
    );


    console.log(
        "seguirán el flujo normal del user.controller."
    );


    console.log("");
}


// ======================================================
// EJECUTAR
// ======================================================

main()
    .then(() => {

        rl.close();

        process.exit(0);

    })
    .catch((error) => {

        console.error("");
        console.error(
            "=================================================="
        );
        console.error(
            " ERROR GENERAL"
        );
        console.error(
            "=================================================="
        );


        console.error(
            error.message
        );


        if (
            process.env.NODE_ENV !==
            "production"
        ) {

            console.error(
                error
            );
        }


        rl.close();

        process.exit(1);
    });