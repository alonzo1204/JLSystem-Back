"use strict";

const path = require("path");
const ExcelJS = require("exceljs");

const Subscription = require("../models/subscription");
const Client = require("../models/client");
const Plan = require("../models/plan");

// ======================================================
// CONFIGURACIÓN
// ======================================================

const OUTPUT_DIRECTORY = __dirname;

const DUPLICATION_STATUS = {
    APPLIED: "APPLIED",
    REVERTED: "REVERTED",
};

// ======================================================
// UTILIDADES GENERALES
// ======================================================

function normalizeText(value) {
    if (value === null || value === undefined) {
        return "";
    }

    return String(value).trim();
}

function normalizeNumber(value, fallback = 0) {
    const number = Number(value);

    return Number.isFinite(number)
        ? number
        : fallback;
}

function normalizeInteger(value, fallback = 0) {
    const number = Number(value);

    return Number.isInteger(number)
        ? number
        : fallback;
}

function normalizeBoolean(value) {
    return value === true
        ? "Sí"
        : "No";
}

function normalizeDuplicationLog(value) {
    return Array.isArray(value)
        ? value
        : [];
}

function getFullName(client) {
    return [
        normalizeText(client?.firstName),
        normalizeText(client?.lastName),
    ]
        .filter(Boolean)
        .join(" ");
}

function formatInterval(interval, intervalCount) {
    const count = normalizeInteger(
        intervalCount,
        0
    );

    if (count <= 0) {
        return "Sin definir";
    }

    const labels = {
        day: count === 1
            ? "día"
            : "días",

        week: count === 1
            ? "semana"
            : "semanas",

        month: count === 1
            ? "mes"
            : "meses",

        year: count === 1
            ? "año"
            : "años",
    };

    const label =
        labels[interval];

    if (!label) {
        return `${count} ${normalizeText(interval)}`;
    }

    return `${count} ${label}`;
}

function translateInterval(interval) {
    const labels = {
        day: "Día",
        week: "Semana",
        month: "Mes",
        year: "Año",
    };

    return labels[interval] ||
        normalizeText(interval);
}

function translateSubscriptionStatus(status) {
    const statuses = {
        pending_validation:
            "Pendiente de validación",

        active:
            "Activa",

        past_due:
            "Pago vencido",

        canceled_grace:
            "Cancelada con gracia",

        canceled_expired:
            "Cancelada vencida",
    };

    return statuses[status] ||
        normalizeText(status);
}

function translateDuplicationStatus(status) {
    const statuses = {
        APPLIED:
            "Aplicada",

        REVERTED:
            "Revertida",
    };

    return statuses[status] ||
        normalizeText(status);
}

function getPlanDuplicationLimit(plan) {
    if (!plan) {
        return 0;
    }

    const interval =
        String(plan.interval || "")
            .trim()
            .toLowerCase();

    const intervalCount =
        Math.max(
            Number.parseInt(
                plan.intervalCount,
                10
            ) || 0,
            0
        );

    /*
     * Convertimos la duración del plan
     * a cantidad de eventos con duplicidad.
     *
     * Reglas:
     * - 1 mes  = 1 uso
     * - 3 meses = 3 usos
     * - 6 meses = 6 usos
     * - 1 año = 12 usos
     */

    switch (interval) {
        case "month":
        case "months":
        case "mes":
        case "meses":
            return intervalCount;

        case "year":
        case "years":
        case "año":
        case "años":
            return intervalCount * 12;

        /*
         * Por seguridad, si alguna vez manejas semanas:
         * 4 semanas se aproximan a 1 mes.
         */
        case "week":
        case "weeks":
        case "semana":
        case "semanas":
            return Math.max(
                Math.round(
                    intervalCount / 4
                ),
                1
            );

        /*
         * Por seguridad, si alguna vez manejas días:
         * 30 días se aproximan a 1 mes.
         */
        case "day":
        case "days":
        case "día":
        case "dias":
        case "días":
            return Math.max(
                Math.round(
                    intervalCount / 30
                ),
                1
            );

        default:
            return 0;
    }
}

function calculateDuplicationInformation(
    subscription,
    plan
) {
    const duplicationLog =
        normalizeDuplicationLog(
            subscription.duplicationLog
        );

    const activeLogEntries =
        duplicationLog.filter(
            entry =>
                entry?.status ===
                DUPLICATION_STATUS.APPLIED
        );

    /*
     * El límite congelado de la suscripción tiene prioridad.
     *
     * Si todavía está en 0 porque recién se agregaron
     * las columnas, utilizamos intervalCount del plan.
     */
    const storedLimit =
        normalizeInteger(
            subscription.duplicationLimit,
            0
        );

    const planLimit =
        getPlanDuplicationLimit(plan);

    const duplicationLimit =
        storedLimit > 0
            ? storedLimit
            : planLimit;

    /*
     * duplicationUsed debe iniciar en cero.
     *
     * Si ya existen entradas APPLIED en el log,
     * usamos el número real de entradas.
     *
     * Si el log está vacío, usamos duplicationUsed,
     * cuyo valor inicial será 0.
     */
    const storedUsed =
        Math.max(
            normalizeInteger(
                subscription.duplicationUsed,
                0
            ),
            0
        );

    const duplicationUsed =
        duplicationLog.length > 0
            ? activeLogEntries.length
            : storedUsed;

    const duplicationRemaining =
        Math.max(
            duplicationLimit -
            duplicationUsed,
            0
        );

    const usagePercentage =
        duplicationLimit > 0
            ? duplicationUsed /
            duplicationLimit
            : 0;

    const appliedEvents =
        activeLogEntries
            .map(
                entry =>
                    normalizeInteger(
                        entry.eventId,
                        0
                    )
            )
            .filter(
                eventId =>
                    eventId > 0
            );

    const totalBonusTickets =
        activeLogEntries.reduce(
            (
                total,
                entry
            ) =>
                total +
                Math.max(
                    normalizeInteger(
                        entry.ticketsDuplicated,
                        0
                    ),
                    0
                ),
            0
        );

    return {
        duplicationLog,
        activeLogEntries,

        duplicationLimit,
        duplicationUsed,
        duplicationRemaining,

        usagePercentage,

        appliedEvents,
        totalBonusTickets,
    };
}

function getCurrencyFormat(currency) {
    switch (
    normalizeText(currency)
        .toUpperCase()
    ) {
        case "USD":
            return '"$" #,##0.00';

        case "EUR":
            return '"€" #,##0.00';

        case "PEN":
        default:
            return '"S/" #,##0.00';
    }
}

function createBorder() {
    return {
        top: {
            style: "thin",
            color: {
                argb: "FFD9E1EA",
            },
        },

        left: {
            style: "thin",
            color: {
                argb: "FFD9E1EA",
            },
        },

        bottom: {
            style: "thin",
            color: {
                argb: "FFD9E1EA",
            },
        },

        right: {
            style: "thin",
            color: {
                argb: "FFD9E1EA",
            },
        },
    };
}

function applyHeaderStyle(row) {
    row.height = 42;

    row.eachCell(
        {
            includeEmpty: true,
        },
        cell => {
            cell.font = {
                bold: true,
                color: {
                    argb: "FFFFFFFF",
                },
                size: 10,
            };

            cell.fill = {
                type: "pattern",
                pattern: "solid",
                fgColor: {
                    argb: "FF263E63",
                },
            };

            cell.alignment = {
                horizontal: "center",
                vertical: "middle",
                wrapText: true,
            };

            cell.border =
                createBorder();
        }
    );
}

function applyDataRowStyle(
    row,
    columnCount,
    rowNumber
) {
    row.height = 24;

    for (
        let columnNumber = 1;
        columnNumber <= columnCount;
        columnNumber += 1
    ) {
        const cell =
            row.getCell(
                columnNumber
            );

        cell.alignment = {
            vertical: "middle",
        };

        cell.border =
            createBorder();

        if (
            rowNumber % 2 === 0
        ) {
            cell.fill = {
                type: "pattern",
                pattern: "solid",
                fgColor: {
                    argb: "FFF5F8FC",
                },
            };
        }
    }
}

function applyTitle(
    sheet,
    lastColumnLetter,
    title,
    subtitle
) {
    sheet.mergeCells(
        `A1:${lastColumnLetter}1`
    );

    const titleCell =
        sheet.getCell("A1");

    titleCell.value =
        title;

    titleCell.font = {
        bold: true,
        size: 17,
        color: {
            argb: "FFFFFFFF",
        },
    };

    titleCell.alignment = {
        horizontal: "center",
        vertical: "middle",
    };

    titleCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
            argb: "FF00B7C7",
        },
    };

    titleCell.border =
        createBorder();

    sheet.getRow(1).height =
        34;

    sheet.mergeCells(
        `A2:${lastColumnLetter}2`
    );

    const subtitleCell =
        sheet.getCell("A2");

    subtitleCell.value =
        subtitle;

    subtitleCell.font = {
        italic: true,
        size: 10,
        color: {
            argb: "FF4F5D73",
        },
    };

    subtitleCell.alignment = {
        horizontal: "center",
        vertical: "middle",
    };

    subtitleCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
            argb: "FFF3F6FA",
        },
    };

    subtitleCell.border =
        createBorder();

    sheet.getRow(2).height =
        24;
}

function setManualHeaders(
    sheet,
    headerRowNumber,
    columns
) {
    const headerRow =
        sheet.getRow(
            headerRowNumber
        );

    columns.forEach(
        (
            column,
            index
        ) => {
            const cell =
                headerRow.getCell(
                    index + 1
                );

            cell.value =
                column.header;
        }
    );

    applyHeaderStyle(
        headerRow
    );
}

function setColumnConfiguration(
    sheet,
    columns
) {
    /*
     * No utilizamos "header" aquí.
     *
     * ExcelJS colocaría automáticamente los títulos
     * en la fila 1 y chocaría con el título combinado.
     */

    sheet.columns =
        columns.map(
            column => ({
                key:
                    column.key,

                width:
                    column.width,

                style:
                    column.style || {},
            })
        );
}

// ======================================================
// CONFIGURACIÓN DE COLUMNAS PRINCIPALES
// ======================================================

const MAIN_COLUMNS = [
    {
        header:
            "ID Suscripción",
        key:
            "subscriptionId",
        width:
            15,
    },
    {
        header:
            "ID Cliente",
        key:
            "clientId",
        width:
            12,
    },
    {
        header:
            "Cliente",
        key:
            "clientName",
        width:
            34,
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
            "Teléfono",
        key:
            "phone",
        width:
            17,
    },
    {
        header:
            "Correo",
        key:
            "email",
        width:
            36,
    },
    {
        header:
            "ID Plan",
        key:
            "planId",
        width:
            11,
    },
    {
        header:
            "Código del plan",
        key:
            "planCode",
        width:
            17,
    },
    {
        header:
            "Plan",
        key:
            "planName",
        width:
            28,
    },
    {
        header:
            "Duración del plan",
        key:
            "duration",
        width:
            18,
    },
    {
        header:
            "Tipo de intervalo",
        key:
            "interval",
        width:
            18,
    },
    {
        header:
            "Cantidad de intervalos",
        key:
            "intervalCount",
        width:
            21,
    },
    {
        header:
            "Precio",
        key:
            "price",
        width:
            14,
    },
    {
        header:
            "Moneda",
        key:
            "currency",
        width:
            12,
    },
    {
        header:
            "Estado",
        key:
            "status",
        width:
            24,
    },
    {
        header:
            "Fecha de inicio",
        key:
            "startAt",
        width:
            17,
    },
    {
        header:
            "Fecha de fin",
        key:
            "endAt",
        width:
            17,
    },
    {
        header:
            "Renovación automática",
        key:
            "autoRenew",
        width:
            21,
    },
    {
        header:
            "Pago validado",
        key:
            "paymentValidated",
        width:
            17,
    },
    {
        header:
            "Comprobante",
        key:
            "receiptImageUrl",
        width:
            22,
    },
    {
        header:
            "Duplicidades permitidas",
        key:
            "duplicationLimit",
        width:
            23,
    },
    {
        header:
            "Duplicidades usadas",
        key:
            "duplicationUsed",
        width:
            21,
    },
    {
        header:
            "Duplicidades restantes",
        key:
            "duplicationRemaining",
        width:
            23,
    },
    {
        header:
            "% de duplicidad consumido",
        key:
            "duplicationUsagePercentage",
        width:
            25,
    },
    {
        header:
            "Eventos duplicados",
        key:
            "duplicatedEventIds",
        width:
            25,
    },
    {
        header:
            "Total tickets bonus generados",
        key:
            "totalBonusTickets",
        width:
            27,
    },
    {
        header:
            "Última duplicación",
        key:
            "lastDuplicationAt",
        width:
            21,
    },
    {
        header:
            "Notas",
        key:
            "notes",
        width:
            35,
    },
];

// ======================================================
// CONFIGURACIÓN DETALLE DUPLICIDADES
// ======================================================

const DUPLICATION_COLUMNS = [
    {
        header:
            "ID Suscripción",
        key:
            "subscriptionId",
        width:
            15,
    },
    {
        header:
            "Cliente",
        key:
            "clientName",
        width:
            34,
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
            "Plan",
        key:
            "planName",
        width:
            28,
    },
    {
        header:
            "Límite de duplicidad",
        key:
            "duplicationLimit",
        width:
            21,
    },
    {
        header:
            "Número de uso",
        key:
            "usageNumber",
        width:
            16,
    },
    {
        header:
            "ID Evento",
        key:
            "eventId",
        width:
            13,
    },
    {
        header:
            "Evento",
        key:
            "eventName",
        width:
            34,
    },
    {
        header:
            "Código de evento",
        key:
            "eventCode",
        width:
            18,
    },
    {
        header:
            "ID Usuario original",
        key:
            "originalUserId",
        width:
            20,
    },
    {
        header:
            "ID Usuario bonus",
        key:
            "bonusUserId",
        width:
            18,
    },
    {
        header:
            "Tickets duplicados",
        key:
            "ticketsDuplicated",
        width:
            20,
    },
    {
        header:
            "Números asignados",
        key:
            "assignedTicketNumbers",
        width:
            50,
    },
    {
        header:
            "Assignment ID",
        key:
            "assignmentId",
        width:
            38,
    },
    {
        header:
            "Estado",
        key:
            "status",
        width:
            17,
    },
    {
        header:
            "Fecha de aplicación",
        key:
            "appliedAt",
        width:
            22,
    },
    {
        header:
            "Fecha de reversión",
        key:
            "revertedAt",
        width:
            22,
    },
    {
        header:
            "Motivo de reversión",
        key:
            "revertedReason",
        width:
            35,
    },
];

// ======================================================
// CONFIGURACIÓN RESUMEN POR PLAN
// ======================================================

const SUMMARY_COLUMNS = [
    {
        header:
            "ID Plan",
        key:
            "planId",
        width:
            11,
    },
    {
        header:
            "Plan",
        key:
            "planName",
        width:
            30,
    },
    {
        header:
            "Código",
        key:
            "planCode",
        width:
            17,
    },
    {
        header:
            "Duración",
        key:
            "duration",
        width:
            18,
    },
    {
        header:
            "Precio",
        key:
            "price",
        width:
            14,
    },
    {
        header:
            "Suscripciones activas",
        key:
            "activeSubscriptions",
        width:
            22,
    },
    {
        header:
            "Duplicidades permitidas",
        key:
            "duplicationAllowed",
        width:
            23,
    },
    {
        header:
            "Duplicidades usadas",
        key:
            "duplicationUsed",
        width:
            21,
    },
    {
        header:
            "Duplicidades restantes",
        key:
            "duplicationRemaining",
        width:
            23,
    },
    {
        header:
            "Tickets bonus generados",
        key:
            "bonusTicketsGenerated",
        width:
            24,
    },
    {
        header:
            "Ingreso total",
        key:
            "totalRevenue",
        width:
            18,
    },
];

// ======================================================
// CONSULTAR SUSCRIPCIONES
// ======================================================

async function getActiveSubscriptions() {
    return Subscription.findAll({
        where: {
            status:
                "active",
        },

        include: [
            {
                model:
                    Client,

                as:
                    "client",

                required:
                    false,

                attributes: [
                    "id",
                    "firstName",
                    "lastName",
                    "email",
                    "dni",
                    "phone",
                ],
            },

            {
                model:
                    Plan,

                as:
                    "plan",

                required:
                    false,

                attributes: [
                    "id",
                    "code",
                    "name",
                    "interval",
                    "intervalCount",
                    "price",
                    "currency",
                    "isActive",
                ],
            },
        ],

        order: [
            [
                "createdAt",
                "DESC",
            ],
            [
                "id",
                "DESC",
            ],
        ],
    });
}

// ======================================================
// CREAR HOJA PRINCIPAL
// ======================================================

function createMainSheet(
    workbook,
    subscriptions
) {
    const sheet =
        workbook.addWorksheet(
            "Suscripciones Activas",
            {
                views: [
                    {
                        state:
                            "frozen",

                        ySplit:
                            4,

                        xSplit:
                            3,

                        topLeftCell:
                            "D5",
                    },
                ],

                pageSetup: {
                    orientation:
                        "landscape",

                    fitToPage:
                        true,

                    fitToWidth:
                        1,

                    fitToHeight:
                        0,

                    paperSize:
                        9,
                },
            }
        );

    setColumnConfiguration(
        sheet,
        MAIN_COLUMNS
    );

    applyTitle(
        sheet,
        "AB",
        "REPORTE DE SUSCRIPCIONES ACTIVAS",
        (
            `Total de suscripciones activas: ${subscriptions.length} | ` +
            `Generado: ${new Date().toLocaleString("es-PE")}`
        )
    );

    setManualHeaders(
        sheet,
        4,
        MAIN_COLUMNS
    );

    let currentRowNumber =
        5;

    for (
        const subscription of subscriptions
    ) {
        const client =
            subscription.client || {};

        const plan =
            subscription.plan || {};

        const duplication =
            calculateDuplicationInformation(
                subscription,
                plan
            );

        const row =
            sheet.getRow(
                currentRowNumber
            );

        row.values = [
            subscription.id,

            client.id ||
            subscription.clientId ||
            "",

            getFullName(client),

            normalizeText(
                client.dni
            ),

            normalizeText(
                client.phone
            ),

            normalizeText(
                client.email
            ),

            plan.id ||
            subscription.planId ||
            "",

            normalizeText(
                plan.code
            ),

            normalizeText(
                plan.name
            ),

            formatInterval(
                plan.interval,
                plan.intervalCount
            ),

            translateInterval(
                plan.interval
            ),

            normalizeInteger(
                plan.intervalCount,
                0
            ),

            normalizeNumber(
                plan.price,
                0
            ),

            normalizeText(
                plan.currency
            ) || "PEN",

            translateSubscriptionStatus(
                subscription.status
            ),

            subscription.startAt
                ? new Date(
                    subscription.startAt
                )
                : null,

            subscription.endAt
                ? new Date(
                    subscription.endAt
                )
                : null,

            normalizeBoolean(
                subscription.autoRenew
            ),

            normalizeBoolean(
                subscription.paymentValidated
            ),

            subscription.receiptImageUrl
                ? "Ver comprobante"
                : "Sin comprobante",

            duplication
                .duplicationLimit,

            duplication
                .duplicationUsed,

            duplication
                .duplicationRemaining,

            duplication
                .usagePercentage,

            duplication
                .appliedEvents
                .join(", "),

            duplication
                .totalBonusTickets,

            subscription.lastDuplicationAt
                ? new Date(
                    subscription.lastDuplicationAt
                )
                : null,

            normalizeText(
                subscription.notes
            ),
        ];

        applyDataRowStyle(
            row,
            MAIN_COLUMNS.length,
            currentRowNumber
        );

        // ================================================
        // DNI Y TELÉFONO COMO TEXTO
        // ================================================

        row.getCell(4).numFmt =
            "@";

        row.getCell(5).numFmt =
            "@";

        // ================================================
        // PRECIO
        // ================================================

        row.getCell(13).numFmt =
            getCurrencyFormat(
                plan.currency
            );

        // ================================================
        // FECHAS
        // ================================================

        row.getCell(16).numFmt =
            "dd/mm/yyyy";

        row.getCell(17).numFmt =
            "dd/mm/yyyy";

        row.getCell(27).numFmt =
            "dd/mm/yyyy hh:mm";

        // ================================================
        // PORCENTAJE
        // ================================================

        row.getCell(24).numFmt =
            "0.00%";

        // ================================================
        // COMPROBANTE CON HIPERVÍNCULO
        // ================================================

        if (
            subscription.receiptImageUrl
        ) {
            const receiptCell =
                row.getCell(20);

            receiptCell.value = {
                text:
                    "Ver comprobante",

                hyperlink:
                    subscription.receiptImageUrl,
            };

            receiptCell.font = {
                color: {
                    argb: "FF009FB0",
                },
                underline:
                    true,
            };
        }

        // ================================================
        // ESTADO
        // ================================================

        const statusCell =
            row.getCell(15);

        statusCell.font = {
            bold:
                true,

            color: {
                argb:
                    "FFFFFFFF",
            },
        };

        statusCell.alignment = {
            horizontal:
                "center",

            vertical:
                "middle",
        };

        statusCell.fill = {
            type:
                "pattern",

            pattern:
                "solid",

            fgColor: {
                argb:
                    "FF00C896",
            },
        };

        // ================================================
        // DUPLICIDADES PERMITIDAS
        // ================================================

        const limitCell =
            row.getCell(21);

        limitCell.alignment = {
            horizontal:
                "center",

            vertical:
                "middle",
        };

        limitCell.font = {
            bold:
                true,

            color: {
                argb:
                    "FF263E63",
            },
        };

        limitCell.fill = {
            type:
                "pattern",

            pattern:
                "solid",

            fgColor: {
                argb:
                    "FFE3ECF8",
            },
        };

        // ================================================
        // DUPLICIDADES USADAS
        // ================================================

        const usedCell =
            row.getCell(22);

        usedCell.alignment = {
            horizontal:
                "center",

            vertical:
                "middle",
        };

        usedCell.font = {
            bold:
                true,

            color: {
                argb:
                    duplication
                        .duplicationUsed > 0
                        ? "FF8A5A00"
                        : "FF176B3A",
            },
        };

        usedCell.fill = {
            type:
                "pattern",

            pattern:
                "solid",

            fgColor: {
                argb:
                    duplication
                        .duplicationUsed > 0
                        ? "FFFFE9BF"
                        : "FFDDF7E8",
            },
        };

        // ================================================
        // DUPLICIDADES RESTANTES
        // ================================================

        const remainingCell =
            row.getCell(23);

        remainingCell.alignment = {
            horizontal:
                "center",

            vertical:
                "middle",
        };

        remainingCell.font = {
            bold:
                true,

            color: {
                argb:
                    duplication
                        .duplicationRemaining > 0
                        ? "FF176B3A"
                        : "FFB00020",
            },
        };

        remainingCell.fill = {
            type:
                "pattern",

            pattern:
                "solid",

            fgColor: {
                argb:
                    duplication
                        .duplicationRemaining > 0
                        ? "FFDDF7E8"
                        : "FFFFD9D9",
            },
        };

        currentRowNumber +=
            1;
    }

    const lastRow =
        Math.max(
            currentRowNumber - 1,
            4
        );

    sheet.autoFilter = {
        from: {
            row:
                4,

            column:
                1,
        },

        to: {
            row:
                lastRow,

            column:
                MAIN_COLUMNS.length,
        },
    };

    sheet.getColumn(3).alignment = {
        vertical:
            "middle",
    };

    sheet.getColumn(4).alignment = {
        horizontal:
            "center",
    };

    sheet.getColumn(5).alignment = {
        horizontal:
            "center",
    };

    for (
        const columnNumber of [
            1,
            2,
            7,
            12,
            14,
            15,
            16,
            17,
            18,
            19,
            21,
            22,
            23,
            24,
            26,
            27,
        ]
    ) {
        sheet.getColumn(
            columnNumber
        ).alignment = {
            horizontal:
                "center",

            vertical:
                "middle",
        };
    }

    return sheet;
}

// ======================================================
// CREAR HOJA DE DUPLICIDADES
// ======================================================

function createDuplicationSheet(
    workbook,
    subscriptions
) {
    const sheet =
        workbook.addWorksheet(
            "Detalle Duplicidades",
            {
                views: [
                    {
                        state:
                            "frozen",

                        ySplit:
                            4,

                        xSplit:
                            3,

                        topLeftCell:
                            "D5",
                    },
                ],

                pageSetup: {
                    orientation:
                        "landscape",

                    fitToPage:
                        true,

                    fitToWidth:
                        1,

                    fitToHeight:
                        0,
                },
            }
        );

    setColumnConfiguration(
        sheet,
        DUPLICATION_COLUMNS
    );

    applyTitle(
        sheet,
        "R",
        "DETALLE DE DUPLICIDADES DE SUSCRIPCIÓN",
        (
            "Historial completo de beneficios aplicados y revertidos"
        )
    );

    setManualHeaders(
        sheet,
        4,
        DUPLICATION_COLUMNS
    );

    let currentRowNumber =
        5;

    let totalLogEntries =
        0;

    for (
        const subscription of subscriptions
    ) {
        const client =
            subscription.client || {};

        const plan =
            subscription.plan || {};

        const duplication =
            calculateDuplicationInformation(
                subscription,
                plan
            );

        for (
            const usage of duplication.duplicationLog
        ) {
            totalLogEntries +=
                1;

            const row =
                sheet.getRow(
                    currentRowNumber
                );

            const assignedNumbers =
                Array.isArray(
                    usage.assignedTicketNumbers
                )
                    ? usage
                        .assignedTicketNumbers
                        .join(", ")
                    : normalizeText(
                        usage.assignedTicketNumbers
                    );

            row.values = [
                subscription.id,

                getFullName(client),

                normalizeText(
                    client.dni
                ),

                normalizeText(
                    plan.name
                ),

                duplication
                    .duplicationLimit,

                normalizeInteger(
                    usage.usageNumber,
                    0
                ),

                normalizeInteger(
                    usage.eventId,
                    0
                ) || "",

                normalizeText(
                    usage.eventName
                ),

                normalizeText(
                    usage.eventCode
                ),

                normalizeInteger(
                    usage.originalUserId,
                    0
                ) || "",

                normalizeInteger(
                    usage.bonusUserId,
                    0
                ) || "",

                normalizeInteger(
                    usage.ticketsDuplicated,
                    0
                ),

                assignedNumbers,

                normalizeText(
                    usage.assignmentId
                ),

                translateDuplicationStatus(
                    usage.status
                ),

                usage.appliedAt
                    ? new Date(
                        usage.appliedAt
                    )
                    : null,

                usage.revertedAt
                    ? new Date(
                        usage.revertedAt
                    )
                    : null,

                normalizeText(
                    usage.revertedReason
                ),
            ];

            applyDataRowStyle(
                row,
                DUPLICATION_COLUMNS.length,
                currentRowNumber
            );

            row.getCell(3).numFmt =
                "@";

            row.getCell(16).numFmt =
                "dd/mm/yyyy hh:mm";

            row.getCell(17).numFmt =
                "dd/mm/yyyy hh:mm";

            const statusCell =
                row.getCell(15);

            statusCell.alignment = {
                horizontal:
                    "center",

                vertical:
                    "middle",
            };

            if (
                usage.status ===
                DUPLICATION_STATUS.APPLIED
            ) {
                statusCell.font = {
                    bold:
                        true,

                    color: {
                        argb:
                            "FF176B3A",
                    },
                };

                statusCell.fill = {
                    type:
                        "pattern",

                    pattern:
                        "solid",

                    fgColor: {
                        argb:
                            "FFDDF7E8",
                    },
                };
            } else if (
                usage.status ===
                DUPLICATION_STATUS.REVERTED
            ) {
                statusCell.font = {
                    bold:
                        true,

                    color: {
                        argb:
                            "FFB00020",
                    },
                };

                statusCell.fill = {
                    type:
                        "pattern",

                    pattern:
                        "solid",

                    fgColor: {
                        argb:
                            "FFFFD9D9",
                    },
                };
            }

            currentRowNumber +=
                1;
        }
    }

    /*
     * Como todavía todos empiezan en cero,
     * es normal que esta hoja no tenga registros.
     *
     * Agregamos una fila informativa para que no parezca error.
     */

    if (
        totalLogEntries === 0
    ) {
        const row =
            sheet.getRow(5);

        sheet.mergeCells(
            "A5:R5"
        );

        const cell =
            row.getCell(1);

        cell.value =
            "Todavía no existen duplicidades utilizadas. Todas las suscripciones empiezan con 0 usos.";

        cell.font = {
            bold:
                true,

            italic:
                true,

            color: {
                argb:
                    "FF176B3A",
            },
        };

        cell.alignment = {
            horizontal:
                "center",

            vertical:
                "middle",
        };

        cell.fill = {
            type:
                "pattern",

            pattern:
                "solid",

            fgColor: {
                argb:
                    "FFDDF7E8",
            },
        };

        cell.border =
            createBorder();

        row.height =
            32;

        currentRowNumber =
            6;
    }

    const lastRow =
        Math.max(
            currentRowNumber - 1,
            4
        );

    if (
        totalLogEntries > 0
    ) {
        sheet.autoFilter = {
            from: {
                row:
                    4,

                column:
                    1,
            },

            to: {
                row:
                    lastRow,

                column:
                    DUPLICATION_COLUMNS.length,
            },
        };
    }

    return sheet;
}

// ======================================================
// CREAR HOJA DE RESUMEN
// ======================================================

function createSummarySheet(
    workbook,
    subscriptions
) {
    const sheet =
        workbook.addWorksheet(
            "Resumen por Plan",
            {
                views: [
                    {
                        state:
                            "frozen",

                        ySplit:
                            4,

                        topLeftCell:
                            "A5",
                    },
                ],

                pageSetup: {
                    orientation:
                        "landscape",

                    fitToPage:
                        true,

                    fitToWidth:
                        1,

                    fitToHeight:
                        0,
                },
            }
        );

    setColumnConfiguration(
        sheet,
        SUMMARY_COLUMNS
    );

    applyTitle(
        sheet,
        "K",
        "RESUMEN DE SUSCRIPCIONES POR PLAN",
        (
            `Total general: ${subscriptions.length} suscripciones activas`
        )
    );

    setManualHeaders(
        sheet,
        4,
        SUMMARY_COLUMNS
    );

    const summaryMap =
        new Map();

    for (
        const subscription of subscriptions
    ) {
        const plan =
            subscription.plan || {};

        const planId =
            plan.id ||
            subscription.planId ||
            "SIN_PLAN";

        const key =
            String(planId);

        const duplication =
            calculateDuplicationInformation(
                subscription,
                plan
            );

        if (
            !summaryMap.has(key)
        ) {
            summaryMap.set(
                key,
                {
                    planId:
                        plan.id ||
                        subscription.planId ||
                        "",

                    planName:
                        normalizeText(
                            plan.name
                        ) ||
                        "Plan no encontrado",

                    planCode:
                        normalizeText(
                            plan.code
                        ),

                    duration:
                        formatInterval(
                            plan.interval,
                            plan.intervalCount
                        ),

                    price:
                        normalizeNumber(
                            plan.price,
                            0
                        ),

                    currency:
                        normalizeText(
                            plan.currency
                        ) ||
                        "PEN",

                    activeSubscriptions:
                        0,

                    duplicationAllowed:
                        0,

                    duplicationUsed:
                        0,

                    duplicationRemaining:
                        0,

                    bonusTicketsGenerated:
                        0,

                    totalRevenue:
                        0,
                }
            );
        }

        const summary =
            summaryMap.get(key);

        summary.activeSubscriptions +=
            1;

        summary.duplicationAllowed +=
            duplication.duplicationLimit;

        summary.duplicationUsed +=
            duplication.duplicationUsed;

        summary.duplicationRemaining +=
            duplication.duplicationRemaining;

        summary.bonusTicketsGenerated +=
            duplication.totalBonusTickets;

        summary.totalRevenue +=
            normalizeNumber(
                plan.price,
                0
            );
    }

    let currentRowNumber =
        5;

    for (
        const summary of summaryMap.values()
    ) {
        const row =
            sheet.getRow(
                currentRowNumber
            );

        row.values = [
            summary.planId,
            summary.planName,
            summary.planCode,
            summary.duration,
            summary.price,
            summary.activeSubscriptions,
            summary.duplicationAllowed,
            summary.duplicationUsed,
            summary.duplicationRemaining,
            summary.bonusTicketsGenerated,
            summary.totalRevenue,
        ];

        applyDataRowStyle(
            row,
            SUMMARY_COLUMNS.length,
            currentRowNumber
        );

        row.getCell(5).numFmt =
            getCurrencyFormat(
                summary.currency
            );

        row.getCell(11).numFmt =
            getCurrencyFormat(
                summary.currency
            );

        const usedCell =
            row.getCell(8);

        usedCell.font = {
            bold:
                true,

            color: {
                argb:
                    summary.duplicationUsed > 0
                        ? "FF8A5A00"
                        : "FF176B3A",
            },
        };

        usedCell.fill = {
            type:
                "pattern",

            pattern:
                "solid",

            fgColor: {
                argb:
                    summary.duplicationUsed > 0
                        ? "FFFFE9BF"
                        : "FFDDF7E8",
            },
        };

        const remainingCell =
            row.getCell(9);

        remainingCell.font = {
            bold:
                true,

            color: {
                argb:
                    summary.duplicationRemaining > 0
                        ? "FF176B3A"
                        : "FFB00020",
            },
        };

        remainingCell.fill = {
            type:
                "pattern",

            pattern:
                "solid",

            fgColor: {
                argb:
                    summary.duplicationRemaining > 0
                        ? "FFDDF7E8"
                        : "FFFFD9D9",
            },
        };

        currentRowNumber +=
            1;
    }

    const lastRow =
        Math.max(
            currentRowNumber - 1,
            4
        );

    sheet.autoFilter = {
        from: {
            row:
                4,

            column:
                1,
        },

        to: {
            row:
                lastRow,

            column:
                SUMMARY_COLUMNS.length,
        },
    };

    for (
        const columnNumber of [
            1,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
        ]
    ) {
        sheet.getColumn(
            columnNumber
        ).alignment = {
            horizontal:
                "center",

            vertical:
                "middle",
        };
    }

    return sheet;
}

// ======================================================
// GENERAR ARCHIVO
// ======================================================

async function exportActiveSubscriptions() {
    console.log(
        "Consultando suscripciones activas..."
    );

    const subscriptions =
        await getActiveSubscriptions();

    console.log(
        `Suscripciones encontradas: ${subscriptions.length}`
    );

    const workbook =
        new ExcelJS.Workbook();

    workbook.creator =
        "JLSystem";

    workbook.lastModifiedBy =
        "JLSystem";

    workbook.company =
        "JLSystem";

    workbook.created =
        new Date();

    workbook.modified =
        new Date();

    workbook.calcProperties.fullCalcOnLoad =
        true;

    createMainSheet(
        workbook,
        subscriptions
    );

    createDuplicationSheet(
        workbook,
        subscriptions
    );

    createSummarySheet(
        workbook,
        subscriptions
    );

    const currentDate =
        new Date();

    const datePart =
        currentDate
            .toISOString()
            .slice(0, 10);

    const timePart =
        currentDate
            .toTimeString()
            .slice(0, 8)
            .replace(
                /:/g,
                "-"
            );

    const fileName =
        `suscripciones_activas_${datePart}_${timePart}.xlsx`;

    const outputPath =
        path.join(
            OUTPUT_DIRECTORY,
            fileName
        );

    await workbook.xlsx.writeFile(
        outputPath
    );

    console.log("");
    console.log(
        "======================================================"
    );

    console.log(
        "EXCEL GENERADO CORRECTAMENTE"
    );

    console.log(
        "======================================================"
    );

    console.log(
        `Archivo: ${outputPath}`
    );

    console.log(
        `Suscripciones exportadas: ${subscriptions.length}`
    );

    console.log(
        "Duplicidades usadas iniciales: 0 cuando no existe historial"
    );

    console.log(
        "Duplicidades restantes: calculadas según intervalCount del plan"
    );

    console.log(
        "======================================================"
    );

    return outputPath;
}

// ======================================================
// EJECUCIÓN
// ======================================================

exportActiveSubscriptions()
    .then(() => {
        process.exit(0);
    })
    .catch(error => {
        console.error("");
        console.error(
            "ERROR GENERANDO EL EXCEL:"
        );

        console.error(
            error
        );

        process.exit(1);
    });