/* eslint-disable no-console */

const readline = require("readline");

const {
    Op,
    fn,
    col,
    where: sequelizeWhere,
} = require("sequelize");

/* ============================================================
   MODELOS
============================================================ */

const User = require("../models/user");
const Event = require("../models/event");
const RaffleNumber = require("../models/RaffleNumber");
const Client = require("../models/client");
const Subscription = require("../models/subscription");
const Plan = require("../models/plan");

/* ============================================================
   CONTROLADOR REAL DE TICKETS
============================================================ */

const {
    assignAvailableTicketsToUser,
} = require("../controllers/raffleNumber.controller");

/* ============================================================
   CONFIGURACIÓN
============================================================ */

const EVENT_ID = 39;

const CONFIRMATION_TEXT =
    "DUPLICAR EVENTO 39";

/*
 * true:
 *   solo auditoría.
 *
 * false:
 *   auditoría + confirmación + ejecución.
 */
const FORCE_DRY_RUN = false;

/*
 * Histórico permitido:
 *
 * 31 = duplicación anterior.
 * 39 = duplicación actual.
 *
 * Después de normalizar duplicationLog,
 * todos los usos válidos deben tener:
 *
 * status: "APPLIED"
 */
const ALLOWED_DUPLICATION_EVENTS =
    new Set([
        31,
        EVENT_ID,
    ]);

/* ============================================================
   HELPERS GENERALES
============================================================ */

function normalizeDni(value) {
    if (
        value === null ||
        value === undefined
    ) {
        return null;
    }

    const dni =
        String(value).trim();

    return dni || null;
}

function parseDate(value) {
    if (!value) {
        return null;
    }

    const date =
        new Date(value);

    if (
        Number.isNaN(
            date.getTime()
        )
    ) {
        return null;
    }

    return date;
}

function hasPaymentReceipt(user) {
    if (
        user?.paymentImage ===
        null ||
        user?.paymentImage ===
        undefined
    ) {
        return false;
    }

    return (
        String(
            user.paymentImage
        )
            .trim()
            .length > 0
    );
}

function normalizeDuplicationLog(value) {
    return Array.isArray(value)
        ? value
        : [];
}

/* ============================================================
   DUPLICATION LOG
   FORMATO ÚNICO
============================================================ */

function isAppliedUsage(entry) {
    return (
        String(
            entry?.status || ""
        )
            .trim()
            .toUpperCase() ===
        "APPLIED"
    );
}

function getAppliedEventIds(
    duplicationLog
) {
    const eventIds =
        new Set();

    for (
        const entry of
        normalizeDuplicationLog(
            duplicationLog
        )
    ) {
        if (
            !isAppliedUsage(
                entry
            )
        ) {
            continue;
        }

        const eventId =
            Number(
                entry?.eventId
            );

        if (
            Number.isInteger(
                eventId
            ) &&
            eventId > 0
        ) {
            eventIds.add(
                eventId
            );
        }
    }

    return [
        ...eventIds,
    ];
}

function validateDuplicationLog(
    duplicationLog
) {
    const appliedEvents =
        getAppliedEventIds(
            duplicationLog
        );

    const invalidEvents =
        appliedEvents.filter(
            eventId =>
                !ALLOWED_DUPLICATION_EVENTS
                    .has(eventId)
        );

    return {
        valid:
            invalidEvents.length ===
            0,

        appliedEvents,

        invalidEvents,

        event31Used:
            appliedEvents.includes(31),

        event39Used:
            appliedEvents.includes(
                EVENT_ID
            ),
    };
}

/* ============================================================
   LÍMITE DEL PLAN
============================================================ */

function getDuplicationLimit(
    subscription,
    plan
) {
    /*
     * Primero respetamos el límite
     * guardado en Subscription.
     */
    const storedLimit =
        Number(
            subscription
                ?.duplicationLimit ||
            0
        );

    if (
        Number.isInteger(
            storedLimit
        ) &&
        storedLimit > 0
    ) {
        return storedLimit;
    }

    /*
     * Fallback correcto:
     *
     * mensual     = 1
     * trimestral  = 3
     * semestral   = 6
     * anual       = 12
     *
     * NO usar intervalCount
     * directamente.
     */
    const interval =
        String(
            plan?.interval ||
            ""
        )
            .trim()
            .toLowerCase();

    switch (interval) {
        case "month":
            return 1;

        case "quarter":
            return 3;

        case "semester":
            return 6;

        case "year":
            return 12;

        default:
            return 0;
    }
}

/* ============================================================
   FECHAS DEL EVENTO
============================================================ */

function getEventWindow(event) {
    const startAt =
        parseDate(
            event.startDate
        );

    const endAt =
        parseDate(
            event.endDate
        );

    if (
        !startAt ||
        !endAt
    ) {
        throw new Error(
            (
                `Evento ${event.id}: ` +
                `startDate/endDate inválidos.`
            )
        );
    }

    if (
        endAt <
        startAt
    ) {
        throw new Error(
            (
                `Evento ${event.id}: ` +
                `endDate es anterior a startDate.`
            )
        );
    }

    return {
        startAt,
        endAt,
    };
}

/* ============================================================
   REGLA DE NEGOCIO DE SUSCRIPCIÓN PARA EL EVENTO
============================================================ */

function subscriptionQualifiesForEvent({
    subscription,
    eventStartAt,
    eventEndAt,
}) {
    const subscriptionStart =
        parseDate(
            subscription.startAt
        );

    const subscriptionEnd =
        parseDate(
            subscription.endAt
        );

    if (
        !subscriptionStart ||
        !subscriptionEnd
    ) {
        return false;
    }

    /*
     * ========================================================
     * REGLA DEFINITIVA
     * ========================================================
     *
     * La suscripción debe haber existido
     * durante alguna parte del evento.
     *
     * Esto implica:
     *
     * startAt <= cierre del evento
     *
     * Y
     *
     * endAt >= inicio del evento
     *
     *
     * EJEMPLO:
     *
     * Evento:
     * 01 agosto ------------ 31 agosto
     *
     * Compras:
     * 02 agosto = 20
     * 10 agosto = 30
     * 20 agosto = 50
     *
     * Suscripción:
     * 31 agosto
     *
     * => CALIFICA.
     * => SE DUPLICAN LOS 100 TICKETS.
     *
     *
     * Si la suscripción empieza:
     *
     * 01 septiembre
     *
     * => NO CALIFICA.
     *
     *
     * Tampoco calificará una suscripción
     * antigua que venció antes de que
     * comenzara el evento.
     * ========================================================
     */

    return (
        subscriptionStart <=
        eventEndAt &&
        subscriptionEnd >=
        eventStartAt
    );
}

/* ============================================================
   CLIENT POR DNI
============================================================ */

async function findClientByDni(
    dni,
    transaction = null
) {
    if (!dni) {
        return null;
    }

    /*
     * TRIM evita diferencias como:
     *
     * "12345678"
     * "12345678 "
     */
    return await Client.findOne({
        where:
            sequelizeWhere(
                fn(
                    "TRIM",
                    col("dni")
                ),
                dni
            ),

        order: [
            [
                "isVerified",
                "DESC",
            ],
            [
                "createdAt",
                "DESC",
            ],
            [
                "id",
                "DESC",
            ],
        ],

        transaction,
    });
}

/* ============================================================
   SUBSCRIPTIONS DEL CLIENT
============================================================ */

async function getClientSubscriptions(
    clientId,
    transaction = null
) {
    return await Subscription.findAll({
        where: {
            clientId,
        },

        include: [
            {
                model:
                    Plan,

                as:
                    "plan",

                required:
                    true,
            },
        ],

        order: [
            [
                "startAt",
                "DESC",
            ],
            [
                "id",
                "DESC",
            ],
        ],

        transaction,
    });
}

/* ============================================================
   EVALUAR SUBSCRIPTION
============================================================ */

function evaluateSubscription({
    subscription,
    eventStartAt,
    eventEndAt,
}) {
    const plan =
        subscription.plan;

    const duplicationLimit =
        getDuplicationLimit(
            subscription,
            plan
        );

    const duplicationLog =
        normalizeDuplicationLog(
            subscription
                .duplicationLog
        );

    const logAudit =
        validateDuplicationLog(
            duplicationLog
        );

    const storedUsed =
        Number(
            subscription
                .duplicationUsed ||
            0
        );

    /*
     * duplicationUsed REAL:
     *
     * cantidad de EVENTOS únicos
     * con status APPLIED.
     */
    const realUsed =
        logAudit
            .appliedEvents
            .length;

    const qualifiesForEvent =
        subscriptionQualifiesForEvent({
            subscription,
            eventStartAt,
            eventEndAt,
        });

    /*
     * El pago de la suscripción
     * sí debe estar validado.
     */
    const paymentValidated =
        subscription
            .paymentValidated ===
        true;

    const validLimit =
        (
            Number.isInteger(
                duplicationLimit
            ) &&
            duplicationLimit > 0
        );

    const counterMatches =
        storedUsed ===
        realUsed;

    /*
     * Si evento39 ya está APPLIED,
     * esta misma suscripción puede
     * completar bonus faltantes
     * sin gastar otro uso.
     */
    const canUseEvent =
        (
            logAudit.event39Used ||
            realUsed <
            duplicationLimit
        );

    return {
        subscription,
        plan,

        duplicationLimit,
        duplicationLog,

        logAudit,

        storedUsed,
        realUsed,

        qualifiesForEvent,

        paymentValidated,

        validLimit,
        counterMatches,

        event39Used:
            logAudit.event39Used,

        canUseEvent,

        usable:
            (
                qualifiesForEvent &&
                paymentValidated &&
                validLimit &&
                logAudit.valid &&
                counterMatches &&
                canUseEvent
            ),
    };
}

/* ============================================================
   RESOLVER SUBSCRIPTION DEL DNI
============================================================ */

async function findRelevantSubscriptionForEvent({
    clientId,
    eventStartAt,
    eventEndAt,
    transaction = null,
}) {
    const subscriptions =
        await getClientSubscriptions(
            clientId,
            transaction
        );

    if (
        subscriptions.length ===
        0
    ) {
        return {
            selected:
                null,

            candidates:
                [],

            allEvaluations:
                [],

            reason:
                "NO_SUBSCRIPTIONS",
        };
    }

    const evaluations =
        subscriptions.map(
            subscription =>
                evaluateSubscription({
                    subscription,
                    eventStartAt,
                    eventEndAt,
                })
        );

    /*
     * Suscripciones que estuvieron
     * vigentes en algún momento
     * antes del cierre del evento.
     */
    const qualifying =
        evaluations.filter(
            evaluation =>
                evaluation
                    .qualifiesForEvent
        );

    if (
        qualifying.length ===
        0
    ) {
        return {
            selected:
                null,

            candidates:
                [],

            allEvaluations:
                evaluations,

            reason:
                "NO_SUBSCRIPTION_DURING_EVENT",
        };
    }

    /*
     * Candidatas completamente válidas.
     */
    const usable =
        qualifying.filter(
            evaluation =>
                evaluation.usable
        );

    if (
        usable.length ===
        0
    ) {
        return {
            selected:
                null,

            candidates:
                qualifying,

            allEvaluations:
                evaluations,

            reason:
                "NO_USABLE_SUBSCRIPTION",
        };
    }

    /*
     * ========================================================
     * PRIORIDAD
     * ========================================================
     *
     * 1. Si alguna ya tiene evento39 APPLIED,
     *    debe seguirse usando esa.
     *
     * 2. Si no, usamos la suscripción válida
     *    con startAt más reciente.
     *
     * Esto maneja renovaciones.
     */
    usable.sort(
        (
            a,
            b
        ) => {
            if (
                a.event39Used &&
                !b.event39Used
            ) {
                return -1;
            }

            if (
                b.event39Used &&
                !a.event39Used
            ) {
                return 1;
            }

            const aStart =
                parseDate(
                    a.subscription
                        .startAt
                )?.getTime() || 0;

            const bStart =
                parseDate(
                    b.subscription
                        .startAt
                )?.getTime() || 0;

            if (
                aStart !==
                bStart
            ) {
                return (
                    bStart -
                    aStart
                );
            }

            return (
                Number(
                    b.subscription.id
                ) -
                Number(
                    a.subscription.id
                )
            );
        }
    );

    return {
        selected:
            usable[0],

        candidates:
            usable,

        allEvaluations:
            evaluations,

        reason:
            "FOUND",
    };
}

/* ============================================================
   SNAPSHOT
============================================================ */

function buildSubscriptionSnapshot({
    subscription,
    plan,
    duplicationLimit,
    duplicationUsed,
    duplicationLog,
    checkedAt,
}) {
    return {
        id:
            subscription.id,

        clientId:
            subscription.clientId,

        planId:
            subscription.planId,

        status:
            subscription.status,

        startAt:
            subscription.startAt,

        endAt:
            subscription.endAt,

        autoRenew:
            subscription.autoRenew,

        paymentValidated:
            subscription
                .paymentValidated,

        planName:
            plan?.name ??
            null,

        planCode:
            plan?.code ??
            null,

        planPrice:
            plan?.price ??
            null,

        planCurrency:
            plan?.currency ??
            null,

        planInterval:
            plan?.interval ??
            null,

        planIntervalCount:
            plan?.intervalCount ??
            null,

        duplicationLimit,

        duplicationUsed,

        duplicationRemaining:
            Math.max(
                duplicationLimit -
                duplicationUsed,
                0
            ),

        duplicationLog,

        usedInCurrentEvent:
            getAppliedEventIds(
                duplicationLog
            ).includes(
                EVENT_ID
            ),

        snapshotAt:
            checkedAt,
    };
}

/* ============================================================
   LEER BONUS EXISTENTE
============================================================ */

async function getExistingBonusResult({
    originalUser,
    transaction = null,
    lock = false,
}) {
    const query = {
        where: {
            subscriptionBonusOfUserId:
                originalUser.id,

            isSubscriptionBonus:
                true,

            eventId:
                EVENT_ID,
        },

        order: [
            [
                "id",
                "ASC",
            ],
        ],

        transaction,
    };

    if (
        lock &&
        transaction
    ) {
        query.lock =
            transaction
                .LOCK.UPDATE;
    }

    const bonuses =
        await User.findAll(
            query
        );

    if (
        bonuses.length ===
        0
    ) {
        return {
            exists:
                false,
        };
    }

    if (
        bonuses.length >
        1
    ) {
        return {
            exists:
                true,

            valid:
                false,

            reason:
                (
                    `Compra #${originalUser.id} ` +
                    `tiene ${bonuses.length} bonus.`
                ),
        };
    }

    const bonus =
        bonuses[0];

    const expected =
        Number(
            originalUser
                .ticketsBought ||
            0
        );

    const bonusQuantity =
        Number(
            bonus
                .ticketsBought ||
            0
        );

    if (
        bonusQuantity !==
        expected
    ) {
        return {
            exists:
                true,

            valid:
                false,

            reason:
                (
                    `Bonus #${bonus.id}: ` +
                    `ticketsBought=${bonusQuantity}, ` +
                    `origen=${expected}.`
                ),
        };
    }

    /*
     * Verificar RaffleNumbers.
     */
    const tickets =
        await RaffleNumber.findAll({
            where: {
                eventId:
                    EVENT_ID,

                userId:
                    bonus.id,

                status:
                    "ASSIGNED",
            },

            attributes: [
                "id",
                "number",
                "assignmentId",
                "ticketIndex",
            ],

            order: [
                [
                    "ticketIndex",
                    "ASC",
                ],
                [
                    "id",
                    "ASC",
                ],
            ],

            transaction,

            ...(
                lock &&
                    transaction
                    ? {
                        lock:
                            transaction
                                .LOCK.UPDATE,
                    }
                    : {}
            ),
        });

    if (
        tickets.length !==
        expected
    ) {
        return {
            exists:
                true,

            valid:
                false,

            reason:
                (
                    `Bonus #${bonus.id}: ` +
                    `${tickets.length} RaffleNumbers ` +
                    `pero debería tener ${expected}.`
                ),
        };
    }

    const assignmentIds =
        [
            ...new Set(
                tickets
                    .map(
                        ticket =>
                            ticket
                                .assignmentId
                    )
                    .filter(Boolean)
            ),
        ];

    return {
        exists:
            true,

        valid:
            true,

        result: {
            originalUserId:
                originalUser.id,

            bonusUserId:
                bonus.id,

            dni:
                originalUser.dni,

            quantity:
                expected,

            assignmentId:
                assignmentIds[0] ||
                null,

            assignedTicketNumbers:
                tickets.map(
                    ticket =>
                        ticket.number
                ),

            existing:
                true,
        },
    };
}

/* ============================================================
   CREAR BONUS USER
============================================================ */

async function createBonusForSourceUser({
    originalUser,
    subscription,
    plan,
    duplicationLimit,
    currentUsed,
    duplicationLog,
    transaction,
}) {
    const quantity =
        Number(
            originalUser
                .ticketsBought ||
            0
        );

    if (
        !Number.isInteger(
            quantity
        ) ||
        quantity <= 0
    ) {
        throw new Error(
            (
                `User #${originalUser.id}: ` +
                `ticketsBought inválido ` +
                `(${originalUser.ticketsBought}).`
            )
        );
    }

    if (
        Number(
            originalUser.eventId
        ) !== EVENT_ID
    ) {
        throw new Error(
            (
                `User #${originalUser.id}: ` +
                `no pertenece al evento ${EVENT_ID}.`
            )
        );
    }

    if (
        originalUser
            .isSubscriptionBonus ===
        true
    ) {
        throw new Error(
            (
                `User #${originalUser.id}: ` +
                `es bonus.`
            )
        );
    }

    /*
     * Las transacciones manuales
     * NO participan.
     */
    if (
        !hasPaymentReceipt(
            originalUser
        )
    ) {
        throw new Error(
            (
                `User #${originalUser.id}: ` +
                `no tiene paymentImage.`
            )
        );
    }

    /*
     * IDEMPOTENCIA.
     *
     * Antes de crear verificamos
     * nuevamente que no exista.
     */
    const existing =
        await getExistingBonusResult({
            originalUser,
            transaction,
            lock:
                true,
        });

    if (
        existing.exists
    ) {
        if (
            existing.valid
        ) {
            return existing.result;
        }

        throw new Error(
            existing.reason
        );
    }

    const now =
        new Date();

    const snapshot =
        buildSubscriptionSnapshot({
            subscription,
            plan,

            duplicationLimit,

            duplicationUsed:
                currentUsed,

            duplicationLog,

            checkedAt:
                now,
        });

    /*
     * Esto SOLO informa si la suscripción
     * ya estaba vigente específicamente
     * cuando ocurrió esa compra.
     *
     * NO determina si obtiene el beneficio.
     */
    const originalPurchaseAt =
        parseDate(
            originalUser.createdAt
        );

    const subscriptionStartAt =
        parseDate(
            subscription.startAt
        );

    const subscriptionEndAt =
        parseDate(
            subscription.endAt
        );

    const subscriptionWasActiveAtOriginalPurchase =
        (
            originalPurchaseAt &&
            subscriptionStartAt &&
            subscriptionEndAt &&
            originalPurchaseAt >=
            subscriptionStartAt &&
            originalPurchaseAt <=
            subscriptionEndAt
        );

    /*
     * ========================================================
     * CREAR USER BONUS
     * ========================================================
     */
    const bonusUser =
        await User.create(
            {
                firstName:
                    originalUser.firstName,

                lastName:
                    originalUser.lastName,

                email:
                    originalUser.email,

                dni:
                    originalUser.dni,

                phone:
                    originalUser.phone,

                location:
                    originalUser.location,

                eventId:
                    EVENT_ID,

                code:
                    originalUser.code,

                ticketsBought:
                    quantity,

                amountPaid:
                    0,

                partialAmountPaid:
                    0,

                paymentImage:
                    null,

                hasPaid:
                    true,

                status:
                    true,

                validationStatus:
                    "VALIDATED",

                /*
                 * MARCA DEL BONUS
                 */
                isSubscriptionBonus:
                    true,

                subscriptionBonusOfUserId:
                    originalUser.id,

                /*
                 * El User bonus sí proviene
                 * del beneficio de esta Subscription.
                 */
                hadActiveSubscriptionAtPurchase:
                    true,

                subscriptionIdAtPurchase:
                    subscription.id,

                subscriptionCheckedAt:
                    now,

                subscriptionSnapshot:
                    snapshot,

                isFromSubscription:
                    false,

                subIdSnapshot:
                    null,

                imgQr:
                    "",

                statusQr:
                    false,

                /*
                 * No hay OCR porque no existe
                 * comprobante adicional.
                 */
                ocrStatus:
                    "SKIPPED",

                paymentNotificationId:
                    null,

                ocrTransaction:
                    null,

                ocrError:
                    null,

                ocrAttempts:
                    0,

                matchScore:
                    null,

                ocrStartedAt:
                    null,

                ocrFinishedAt:
                    null,

                matchedAt:
                    now,

                autoNote:
                    (
                        `BONUS SUSCRIPCIÓN EVENTO ${EVENT_ID}. ` +
                        `Compra origen #${originalUser.id}. ` +
                        `Subscription #${subscription.id}. ` +
                        `Tickets duplicados: ${quantity}. ` +
                        (
                            subscriptionWasActiveAtOriginalPurchase
                                ? (
                                    "Suscripción vigente al momento " +
                                    "de la compra."
                                )
                                : (
                                    "Compra incluida retroactivamente " +
                                    "porque el DNI adquirió/mantuvo " +
                                    "una suscripción válida antes " +
                                    "del cierre del evento."
                                )
                        )
                    ),
            },
            {
                transaction,
            }
        );

    /*
     * ========================================================
     * ASIGNAR TICKETS USANDO EL CONTROLADOR REAL
     * ========================================================
     *
     * NO insertamos RaffleNumbers manualmente.
     */
    const assignment =
        await assignAvailableTicketsToUser(
            bonusUser,
            quantity,
            transaction
        );

    if (!assignment) {
        throw new Error(
            (
                `Bonus #${bonusUser.id}: ` +
                `assignAvailableTicketsToUser ` +
                `no respondió.`
            )
        );
    }

    if (
        assignment.skipped ===
        true
    ) {
        throw new Error(
            (
                `Bonus #${bonusUser.id}: ` +
                `asignación omitida. ` +
                `Razón: ${assignment.reason || "-"}`
            )
        );
    }

    if (
        Number(
            assignment
                .assignedCount ||
            0
        ) !== quantity
    ) {
        throw new Error(
            (
                `Bonus #${bonusUser.id}: ` +
                `esperados ${quantity} tickets, ` +
                `asignados ` +
                `${assignment.assignedCount || 0}.`
            )
        );
    }

    return {
        originalUserId:
            originalUser.id,

        bonusUserId:
            bonusUser.id,

        dni:
            normalizeDni(
                originalUser.dni
            ),

        quantity,

        assignmentId:
            assignment
                .assignmentId ||
            null,

        assignedTicketNumbers:
            Array.isArray(
                assignment.tickets
            )
                ? assignment.tickets
                : [],

        existing:
            false,
    };
}

/* ============================================================
   REGISTRAR EVENTO 39 EN duplicationLog
============================================================ */

async function registerEvent39Usage({
    event,
    subscription,
    sourceResults,
    transaction,
}) {
    const oldLog =
        normalizeDuplicationLog(
            subscription
                .duplicationLog
        );

    const audit =
        validateDuplicationLog(
            oldLog
        );

    /*
     * Si 39 ya está registrado:
     *
     * NO incrementamos.
     *
     * Esto permite reanudar un proceso
     * incompleto sin consumir doble uso.
     */
    if (
        audit.event39Used
    ) {
        return {
            alreadyRegistered:
                true,

            duplicationUsed:
                audit
                    .appliedEvents
                    .length,
        };
    }

    const duplicationLimit =
        getDuplicationLimit(
            subscription,
            subscription.plan
        );

    if (
        audit
            .appliedEvents
            .length >=
        duplicationLimit
    ) {
        throw new Error(
            (
                `Subscription #${subscription.id}: ` +
                `límite agotado antes de registrar ` +
                `evento ${EVENT_ID}.`
            )
        );
    }

    const oldUsageNumbers =
        oldLog.map(
            entry =>
                Number(
                    entry
                        ?.usageNumber ||
                    0
                )
        );

    const usageNumber =
        Math.max(
            0,
            ...oldUsageNumbers
        ) + 1;

    const originalUserIds =
        [
            ...new Set(
                sourceResults.map(
                    item =>
                        Number(
                            item.originalUserId
                        )
                )
            ),
        ];

    const bonusUserIds =
        [
            ...new Set(
                sourceResults.map(
                    item =>
                        Number(
                            item.bonusUserId
                        )
                )
            ),
        ];

    const assignmentIds =
        [
            ...new Set(
                sourceResults
                    .map(
                        item =>
                            item.assignmentId
                    )
                    .filter(Boolean)
            ),
        ];

    const assignedTicketNumbers =
        sourceResults.flatMap(
            item =>
                item
                    .assignedTicketNumbers ||
                []
        );

    const ticketsDuplicated =
        sourceResults.reduce(
            (
                total,
                item
            ) =>
                total +
                Number(
                    item.quantity ||
                    0
                ),
            0
        );

    const now =
        new Date();

    /*
     * ========================================================
     * FORMATO CANÓNICO
     * ========================================================
     */
    const newUsage = {
        usageNumber,

        eventId:
            EVENT_ID,

        eventName:
            event.name ||
            null,

        eventCode:
            event.eventCode ||
            null,

        source:
            "SUBSCRIPTION_DUPLICATION",

        status:
            "APPLIED",

        originalUserId:
            originalUserIds[0] ||
            null,

        originalUserIds,

        bonusUserId:
            bonusUserIds[0] ||
            null,

        bonusUserIds,

        dni:
            sourceResults[0]
                ?.dni ||
            null,

        ticketsDuplicated,

        sourceTransactions:
            originalUserIds.length,

        assignmentId:
            assignmentIds[0] ||
            null,

        assignmentIds,

        assignedTicketNumbers,

        appliedAt:
            now.toISOString(),

        revertedAt:
            null,

        revertedReason:
            null,
    };

    const updatedLog = [
        ...oldLog,
        newUsage,
    ];

    const updatedAppliedEvents =
        getAppliedEventIds(
            updatedLog
        );

    await subscription.update(
        {
            duplicationLimit,

            duplicationUsed:
                updatedAppliedEvents
                    .length,

            duplicationLog:
                updatedLog,

            lastDuplicationAt:
                now,
        },
        {
            transaction,
        }
    );

    return {
        alreadyRegistered:
            false,

        duplicationUsed:
            updatedAppliedEvents
                .length,

        duplicationLimit,

        ticketsDuplicated,

        newUsage,
    };
}

/* ============================================================
   AGRUPAR USERS POR DNI
============================================================ */

function groupUsersByDni(users) {
    const map =
        new Map();

    for (
        const user of
        users
    ) {
        const dni =
            normalizeDni(
                user.dni
            );

        if (!dni) {
            continue;
        }

        if (
            !map.has(dni)
        ) {
            map.set(
                dni,
                []
            );
        }

        map
            .get(dni)
            .push(user);
    }

    return map;
}

/* ============================================================
   DESCRIBIR RECHAZO
============================================================ */

function describeRejectedSubscriptions(
    evaluations
) {
    if (
        !Array.isArray(
            evaluations
        ) ||
        evaluations.length === 0
    ) {
        return (
            "NO - SIN SUSCRIPCIÓN"
        );
    }

    const qualifying =
        evaluations.filter(
            item =>
                item
                    .qualifiesForEvent
        );

    if (
        qualifying.length ===
        0
    ) {
        return (
            "NO - SIN SUSCRIPCIÓN VÁLIDA ANTES DEL CIERRE"
        );
    }

    if (
        qualifying.some(
            item =>
                !item.logAudit.valid
        )
    ) {
        return (
            "REVISAR - EVENTOS HISTÓRICOS INVÁLIDOS"
        );
    }

    if (
        qualifying.some(
            item =>
                !item.counterMatches
        )
    ) {
        return (
            "REVISAR - duplicationUsed NO COINCIDE CON LOG"
        );
    }

    if (
        qualifying.every(
            item =>
                !item.paymentValidated
        )
    ) {
        return (
            "NO - SUSCRIPCIÓN NO VALIDADA"
        );
    }

    if (
        qualifying.every(
            item =>
                !item.validLimit
        )
    ) {
        return (
            "REVISAR - LÍMITE INVÁLIDO"
        );
    }

    if (
        qualifying.every(
            item =>
                !item.canUseEvent
        )
    ) {
        return (
            "NO - LÍMITE AGOTADO"
        );
    }

    return (
        "REVISAR - SUSCRIPCIÓN NO UTILIZABLE"
    );
}

/* ============================================================
   AUDITORÍA PRINCIPAL
============================================================ */

async function analyze() {
    console.log("");
    console.log(
        "============================================================"
    );
    console.log(
        ` AUDITORÍA PREVIA - EVENTO ${EVENT_ID}`
    );
    console.log(
        "============================================================"
    );
    console.log("");

    /* ========================================================
       EVENTO
    ======================================================== */

    const event =
        await Event.findByPk(
            EVENT_ID
        );

    if (!event) {
        throw new Error(
            (
                `Evento ${EVENT_ID} ` +
                `no existe.`
            )
        );
    }

    const {
        startAt:
        eventStartAt,

        endAt:
        eventEndAt,
    } =
        getEventWindow(
            event
        );

    console.log(
        `Evento: ${event.name || "-"}`
    );

    console.log(
        `Código: ${event.eventCode || "-"}`
    );

    console.log(
        `Inicio: ${eventStartAt.toISOString()}`
    );

    console.log(
        `Cierre: ${eventEndAt.toISOString()}`
    );

    console.log(
        `raffleMode: ${event.raffleMode}`
    );

    console.log(
        `autoTicketAssignment: ${event.autoTicketAssignment}`
    );

    console.log("");

    if (
        event.raffleMode !==
        "INCREMENTAL_POOL"
    ) {
        throw new Error(
            (
                `Evento ${EVENT_ID}: ` +
                `raffleMode debe ser INCREMENTAL_POOL.`
            )
        );
    }

    if (
        event.autoTicketAssignment !==
        true
    ) {
        throw new Error(
            (
                `Evento ${EVENT_ID}: ` +
                `autoTicketAssignment debe ser true.`
            )
        );
    }

    if (
        typeof
        assignAvailableTicketsToUser !==
        "function"
    ) {
        throw new Error(
            (
                "assignAvailableTicketsToUser " +
                "no está exportada."
            )
        );
    }

    /* ========================================================
       USERS ORIGINALES
       
       IMPORTANTE:
       
       isSubscriptionBonus puede estar
       en false O null.
    ======================================================== */

    const originalUsers =
        await User.findAll({
            where: {
                eventId:
                    EVENT_ID,

                [Op.or]: [
                    {
                        isSubscriptionBonus:
                            false,
                    },
                    {
                        isSubscriptionBonus:
                            null,
                    },
                ],
            },

            order: [
                [
                    "createdAt",
                    "ASC",
                ],
                [
                    "id",
                    "ASC",
                ],
            ],
        });

    const usersByDni =
        groupUsersByDni(
            originalUsers
        );

    const auditRows = [];

    /*
     * Una entrada por Subscription.
     */
    const executableBySubscription =
        new Map();

    /* ========================================================
       CONTADORES
    ======================================================== */

    let totalOriginalTickets =
        0;

    let transactionsWithReceipt =
        0;

    let ticketsWithReceipt =
        0;

    let manualTransactions =
        0;

    let manualTickets =
        0;

    let usersWithoutDni =
        0;

    let ticketsWithoutDni =
        0;

    let dniWithoutClient =
        0;

    let dniWithoutApplicableSubscription =
        0;

    let exhaustedDni =
        0;

    let invalidLimitCount =
        0;

    let counterMismatchCount =
        0;

    let invalidHistoricalEventsCount =
        0;

    let multipleCandidateCount =
        0;

    let eligibleDniCount =
        0;

    let eligibleSourceTransactions =
        0;

    let eligibleTickets =
        0;

    let existingValidBonusTransactions =
        0;

    let existingValidBonusTickets =
        0;

    let missingBonusTransactions =
        0;

    let missingBonusTickets =
        0;

    let alreadyCompletedDni =
        0;

    let blockingIssues =
        0;

    /* ========================================================
       TOTAL GLOBAL
    ======================================================== */

    for (
        const user of
        originalUsers
    ) {
        const quantity =
            Number(
                user.ticketsBought ||
                0
            );

        totalOriginalTickets +=
            quantity;

        if (
            !normalizeDni(
                user.dni
            )
        ) {
            usersWithoutDni++;

            ticketsWithoutDni +=
                quantity;
        }
    }

    /* ========================================================
       PROCESAR CADA DNI
    ======================================================== */

    for (
        const [
            dni,
            usersForDni
        ] of
        usersByDni.entries()
    ) {
        /*
         * CON COMPROBANTE
         */
        const paidUsers =
            usersForDni.filter(
                hasPaymentReceipt
            );

        /*
         * MANUALES
         */
        const manualUsers =
            usersForDni.filter(
                user =>
                    !hasPaymentReceipt(
                        user
                    )
            );

        const totalTickets =
            usersForDni.reduce(
                (
                    total,
                    user
                ) =>
                    total +
                    Number(
                        user.ticketsBought ||
                        0
                    ),
                0
            );

        const paidTicketCount =
            paidUsers.reduce(
                (
                    total,
                    user
                ) =>
                    total +
                    Number(
                        user.ticketsBought ||
                        0
                    ),
                0
            );

        const manualTicketCount =
            manualUsers.reduce(
                (
                    total,
                    user
                ) =>
                    total +
                    Number(
                        user.ticketsBought ||
                        0
                    ),
                0
            );

        transactionsWithReceipt +=
            paidUsers.length;

        ticketsWithReceipt +=
            paidTicketCount;

        manualTransactions +=
            manualUsers.length;

        manualTickets +=
            manualTicketCount;

        const name =
            (
                `${usersForDni[0]?.firstName || ""} ` +
                `${usersForDni[0]?.lastName || ""}`
            ).trim();

        const baseRow = {
            DNI:
                dni,

            Nombre:
                name,

            Compras:
                usersForDni.length,

            Tickets:
                totalTickets,

            ComprasPagadas:
                paidUsers.length,

            TicketsPagados:
                paidTicketCount,

            ComprasManuales:
                manualUsers.length,

            TicketsManuales:
                manualTicketCount,

            Client:
                "-",

            Subscription:
                "-",

            Plan:
                "-",

            InicioSub:
                "-",

            FinSub:
                "-",

            Limite:
                0,

            Usados:
                0,

            EventosUsados:
                "-",

            Restantes:
                0,

            BonusExistentes:
                0,

            TicketsBonusExistentes:
                0,

            BonusFaltantes:
                0,

            TicketsADuplicar:
                0,

            Accion:
                "",
        };

        /*
         * Si todo es manual,
         * no hay nada que duplicar.
         */
        if (
            paidUsers.length ===
            0
        ) {
            auditRows.push({
                ...baseRow,

                Accion:
                    "NO - TODO INGRESO MANUAL",
            });

            continue;
        }

        /* ======================================================
           CLIENT
        ====================================================== */

        const client =
            await findClientByDni(
                dni
            );

        if (!client) {
            dniWithoutClient++;

            auditRows.push({
                ...baseRow,

                Accion:
                    "NO - SIN CLIENT",
            });

            continue;
        }

        baseRow.Client =
            client.id;

        /* ======================================================
           SUBSCRIPTION
        ====================================================== */

        const subscriptionResult =
            await findRelevantSubscriptionForEvent({
                clientId:
                    client.id,

                eventStartAt,
                eventEndAt,
            });

        /*
         * Solo es informativo.
         *
         * No bloquea porque tenemos regla
         * determinística para seleccionar.
         */
        if (
            subscriptionResult
                .candidates
                .length > 1
        ) {
            multipleCandidateCount++;
        }

        const selected =
            subscriptionResult
                .selected;

        /*
         * NO ENCONTRÓ SUBSCRIPTION APLICABLE
         */
        if (!selected) {
            dniWithoutApplicableSubscription++;

            const reason =
                describeRejectedSubscriptions(
                    subscriptionResult
                        .allEvaluations
                );

            const qualifying =
                subscriptionResult
                    .allEvaluations
                    .filter(
                        item =>
                            item
                                .qualifiesForEvent
                    );

            /*
             * LOG INVÁLIDO
             */
            if (
                qualifying.some(
                    item =>
                        !item.logAudit.valid
                )
            ) {
                invalidHistoricalEventsCount++;
                blockingIssues++;
            }

            /*
             * COUNTER INCONSISTENTE
             */
            if (
                qualifying.some(
                    item =>
                        !item.counterMatches
                )
            ) {
                counterMismatchCount++;
                blockingIssues++;
            }

            /*
             * LIMIT INVÁLIDO
             */
            if (
                qualifying.some(
                    item =>
                        !item.validLimit
                )
            ) {
                invalidLimitCount++;
                blockingIssues++;
            }

            /*
             * LÍMITE AGOTADO
             */
            if (
                qualifying.length >
                0 &&
                qualifying.every(
                    item =>
                        !item.canUseEvent
                )
            ) {
                exhaustedDni++;
            }

            auditRows.push({
                ...baseRow,

                Accion:
                    reason,
            });

            continue;
        }

        const subscription =
            selected.subscription;

        const plan =
            selected.plan;

        baseRow.Subscription =
            subscription.id;

        baseRow.Plan =
            plan?.name ||
            "-";

        baseRow.InicioSub =
            subscription
                .startAt ||
            "-";

        baseRow.FinSub =
            subscription
                .endAt ||
            "-";

        baseRow.Limite =
            selected
                .duplicationLimit;

        baseRow.Usados =
            selected
                .realUsed;

        baseRow.EventosUsados =
            selected
                .logAudit
                .appliedEvents
                .length
                ? selected
                    .logAudit
                    .appliedEvents
                    .join(", ")
                : "-";

        baseRow.Restantes =
            Math.max(
                selected
                    .duplicationLimit -
                selected
                    .realUsed,
                0
            );

        /* ======================================================
           REGLA CENTRAL
        ======================================================
           
           UNA VEZ QUE EL DNI TIENE UNA
           SUSCRIPCIÓN QUE CALIFICA:
           
           TODAS LAS COMPRAS CON paymentImage
           DEL EVENTO 39 SE DUPLICAN.
           
           NO SE FILTRA POR createdAt
           DE LA COMPRA.
        ====================================================== */

        const sourceEntries =
            [];

        let rowBlocking =
            false;

        let existingCount =
            0;

        let existingTickets =
            0;

        let missingCount =
            0;

        let missingTickets =
            0;

        for (
            const originalUser of
            paidUsers
        ) {
            const existing =
                await getExistingBonusResult({
                    originalUser,
                });

            /*
             * BONUS EXISTENTE PERO MAL
             */
            if (
                existing.exists &&
                !existing.valid
            ) {
                rowBlocking =
                    true;

                blockingIssues++;

                auditRows.push({
                    ...baseRow,

                    Accion:
                        (
                            "REVISAR - " +
                            existing.reason
                        ),
                });

                break;
            }

            /*
             * BONUS YA EXISTENTE Y CORRECTO
             */
            if (
                existing.exists
            ) {
                existingCount++;

                existingTickets +=
                    Number(
                        originalUser
                            .ticketsBought ||
                        0
                    );

                sourceEntries.push({
                    originalUserId:
                        originalUser.id,

                    existingResult:
                        existing.result,
                });
            }

            /*
             * FALTA CREAR BONUS
             */
            else {
                missingCount++;

                missingTickets +=
                    Number(
                        originalUser
                            .ticketsBought ||
                        0
                    );

                sourceEntries.push({
                    originalUserId:
                        originalUser.id,

                    existingResult:
                        null,
                });
            }
        }

        if (rowBlocking) {
            continue;
        }

        baseRow.BonusExistentes =
            existingCount;

        baseRow.TicketsBonusExistentes =
            existingTickets;

        baseRow.BonusFaltantes =
            missingCount;

        baseRow.TicketsADuplicar =
            missingTickets;

        /*
         * Este DNI sí tiene derecho
         * al beneficio del evento.
         */
        eligibleDniCount++;

        eligibleSourceTransactions +=
            paidUsers.length;

        eligibleTickets +=
            paidTicketCount;

        existingValidBonusTransactions +=
            existingCount;

        existingValidBonusTickets +=
            existingTickets;

        missingBonusTransactions +=
            missingCount;

        missingBonusTickets +=
            missingTickets;

        /*
         * YA ESTÁ 100% TERMINADO.
         */
        if (
            missingCount === 0 &&
            selected.event39Used
        ) {
            alreadyCompletedDni++;

            auditRows.push({
                ...baseRow,

                Accion:
                    "OK - YA COMPLETO",
            });

            continue;
        }

        /*
         * CASOS:
         *
         * A) Falta bonus y falta log
         *    => DUPLICAR
         *
         * B) Bonus ya existen pero falta log
         *    => registrar solamente log
         *
         * C) 39 ya está en log pero faltan bonus
         *    => completar bonus sin otro uso
         */
        let action =
            "DUPLICAR";

        if (
            selected.event39Used &&
            missingCount > 0
        ) {
            action =
                (
                    "COMPLETAR BONUS FALTANTES - " +
                    "EVENTO 39 YA REGISTRADO"
                );
        } else if (
            !selected.event39Used &&
            missingCount === 0
        ) {
            action =
                "REGISTRAR EVENTO 39 EN LOG";
        }

        auditRows.push({
            ...baseRow,

            Accion:
                action,
        });

        /* ======================================================
           AGRUPAR EJECUCIÓN POR SUBSCRIPTION
        ====================================================== */

        if (
            !executableBySubscription
                .has(
                    subscription.id
                )
        ) {
            executableBySubscription.set(
                subscription.id,
                {
                    subscriptionId:
                        subscription.id,

                    clientId:
                        client.id,

                    dni,

                    sourceEntries:
                        [],

                    event39AlreadyRegistered:
                        selected.event39Used,
                }
            );
        }

        const group =
            executableBySubscription
                .get(
                    subscription.id
                );

        /*
         * Una Subscription no debería
         * pertenecer a dos DNI.
         */
        if (
            group.dni !==
            dni
        ) {
            throw new Error(
                (
                    `Subscription #${subscription.id} ` +
                    `aparece asociada a DNI ` +
                    `${group.dni} y ${dni}.`
                )
            );
        }

        group.sourceEntries.push(
            ...sourceEntries
        );
    }

    /* ========================================================
       CANDIDATOS
    ======================================================== */

    const executableRows =
        auditRows.filter(
            row =>
                [
                    "DUPLICAR",

                    "REGISTRAR EVENTO 39 EN LOG",

                    (
                        "COMPLETAR BONUS FALTANTES - " +
                        "EVENTO 39 YA REGISTRADO"
                    ),
                ].includes(
                    row.Accion
                )
        );

    console.log("");
    console.log(
        "============================================================"
    );
    console.log(
        " CANDIDATOS"
    );
    console.log(
        "============================================================"
    );
    console.log("");

    console.table(
        executableRows.map(
            row => ({
                DNI:
                    row.DNI,

                Nombre:
                    row.Nombre,

                Plan:
                    row.Plan,

                Subscription:
                    row.Subscription,

                InicioSub:
                    row.InicioSub,

                FinSub:
                    row.FinSub,

                Compras:
                    row.ComprasPagadas,

                Tickets:
                    row.TicketsPagados,

                Manuales:
                    row.TicketsManuales,

                Uso:
                    `${row.Usados}/${row.Limite}`,

                Eventos:
                    row.EventosUsados,

                BonusExistentes:
                    row.TicketsBonusExistentes,

                Nuevos:
                    row.TicketsADuplicar,

                Accion:
                    row.Accion,
            })
        )
    );

    /* ========================================================
       REQUIEREN REVISIÓN
    ======================================================== */

    const reviewRows =
        auditRows.filter(
            row =>
                String(
                    row.Accion
                ).startsWith(
                    "REVISAR"
                )
        );

    if (
        reviewRows.length >
        0
    ) {
        console.log("");
        console.log(
            "============================================================"
        );
        console.log(
            " REQUIEREN REVISIÓN"
        );
        console.log(
            "============================================================"
        );

        console.table(
            reviewRows.map(
                row => ({
                    DNI:
                        row.DNI,

                    Nombre:
                        row.Nombre,

                    Subscription:
                        row.Subscription,

                    Plan:
                        row.Plan,

                    Resultado:
                        row.Accion,
                })
            )
        );
    }

    /* ========================================================
       RESUMEN FINAL
    ======================================================== */

    console.log("");
    console.log(
        "============================================================"
    );
    console.log(
        " RESUMEN FINAL DE AUDITORÍA"
    );
    console.log(
        "============================================================"
    );

    console.log("");

    console.log(
        `Evento:                         ${EVENT_ID}`
    );

    console.log(
        `Transacciones originales:       ${originalUsers.length}`
    );

    console.log(
        `DNI únicos válidos:             ${usersByDni.size}`
    );

    console.log(
        `Tickets originales totales:     ${totalOriginalTickets}`
    );

    console.log("");

    console.log(
        `Transacciones con comprobante:  ${transactionsWithReceipt}`
    );

    console.log(
        `Tickets con comprobante:        ${ticketsWithReceipt}`
    );

    console.log(
        `Transacciones manuales:         ${manualTransactions}`
    );

    console.log(
        `Tickets manuales excluidos:     ${manualTickets}`
    );

    console.log(
        `Transacciones sin DNI:          ${usersWithoutDni}`
    );

    console.log(
        `Tickets sin DNI:                ${ticketsWithoutDni}`
    );

    console.log("");

    console.log(
        `DNI sin Client:                 ${dniWithoutClient}`
    );

    console.log(
        `DNI sin suscripción aplicable:  ${dniWithoutApplicableSubscription}`
    );

    console.log(
        `DNI límite agotado:             ${exhaustedDni}`
    );

    console.log("");

    console.log(
        `DNI CON BENEFICIO:              ${eligibleDniCount}`
    );

    console.log(
        `Compras que califican:          ${eligibleSourceTransactions}`
    );

    console.log(
        `Tickets que califican:          ${eligibleTickets}`
    );

    console.log("");

    console.log(
        `Bonus ya existentes válidos:    ${existingValidBonusTransactions}`
    );

    console.log(
        `Tickets bonus ya existentes:    ${existingValidBonusTickets}`
    );

    console.log(
        `BONUS USERS A CREAR:            ${missingBonusTransactions}`
    );

    console.log(
        `TICKETS BONUS A CREAR:          ${missingBonusTickets}`
    );

    console.log("");

    console.log(
        `DNI ya completamente listos:    ${alreadyCompletedDni}`
    );

    console.log(
        `Subscriptions a procesar:       ${executableBySubscription.size}`
    );

    console.log("");

    console.log(
        `Límites inválidos:              ${invalidLimitCount}`
    );

    console.log(
        `Contadores inconsistentes:      ${counterMismatchCount}`
    );

    console.log(
        `Logs históricos inválidos:      ${invalidHistoricalEventsCount}`
    );

    console.log(
        `Múltiples subscriptions cand.:  ${multipleCandidateCount}`
    );

    console.log("");

    if (
        blockingIssues >
        0
    ) {
        console.log(
            "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
        );

        console.log(
            (
                ` HAY ${blockingIssues} ` +
                `INCONSISTENCIA(S) BLOQUEANTE(S)`
            )
        );

        console.log(
            " NO SE PERMITIRÁ EJECUTAR."
        );

        console.log(
            "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
        );
    } else {
        console.log(
            "✓ AUDITORÍA LIMPIA."
        );

        console.log(
            "✓ No existen inconsistencias bloqueantes."
        );
    }

    return {
        event,

        eventStartAt,
        eventEndAt,

        auditRows,

        executableBySubscription,

        eligibleDniCount,

        eligibleSourceTransactions,

        eligibleTickets,

        existingValidBonusTransactions,

        existingValidBonusTickets,

        missingBonusTransactions,

        missingBonusTickets,

        blockingIssues,
    };
}

/* ============================================================
   CONFIRMACIÓN
============================================================ */

function askConfirmation(
    audit
) {
    return new Promise(
        resolve => {
            const rl =
                readline.createInterface({
                    input:
                        process.stdin,

                    output:
                        process.stdout,
                });

            console.log("");
            console.log(
                "============================================================"
            );
            console.log(
                " CONFIRMACIÓN DE EJECUCIÓN"
            );
            console.log(
                "============================================================"
            );

            console.log("");

            console.log(
                `DNI que recibirán beneficio:    ${audit.eligibleDniCount}`
            );

            console.log(
                `Transacciones que califican:     ${audit.eligibleSourceTransactions}`
            );

            console.log(
                `Tickets que califican:           ${audit.eligibleTickets}`
            );

            console.log("");

            console.log(
                `Bonus Users NUEVOS:              ${audit.missingBonusTransactions}`
            );

            console.log(
                `RaffleNumbers NUEVOS:            ${audit.missingBonusTickets}`
            );

            console.log(
                `Subscriptions a procesar:        ${audit.executableBySubscription.size}`
            );

            console.log("");

            console.log(
                "Esta operación CREARÁ Users bonus,"
            );

            console.log(
                "ASIGNARÁ RaffleNumbers usando el controlador real"
            );

            console.log(
                "y MODIFICARÁ duplicationLog."
            );

            console.log("");

            console.log(
                "Para ejecutar escribe exactamente:"
            );

            console.log("");

            console.log(
                `    ${CONFIRMATION_TEXT}`
            );

            console.log("");

            rl.question(
                "> ",
                answer => {
                    rl.close();

                    resolve(
                        String(
                            answer
                        ).trim() ===
                        CONFIRMATION_TEXT
                    );
                }
            );
        }
    );
}

/* ============================================================
   EJECUCIÓN
============================================================ */

async function execute(
    audit
) {
    // Este script crea bonus con reglas propias, fuera del motor central
    // (services/subscriptionDuplication.service.js). Queda solo el análisis.
    if (process.env.ALLOW_HISTORICAL_BONUS_SCRIPT !== "true") {
        throw new Error(
            "Ejecución bloqueada: requiere autorización del propietario (ALLOW_HISTORICAL_BONUS_SCRIPT=true)."
        );
    }

    console.log("");
    console.log(
        "============================================================"
    );
    console.log(
        ` EJECUTANDO DUPLICACIÓN EVENTO ${EVENT_ID}`
    );
    console.log(
        "============================================================"
    );

    let processedSubscriptions =
        0;

    let createdBonusUsers =
        0;

    let createdTickets =
        0;

    let existingBonusUsers =
        0;

    for (
        const [
            subscriptionId,
            group
        ] of
        audit
            .executableBySubscription
            .entries()
    ) {
        /*
         * TRANSACCIÓN COMPLETA
         * POR SUBSCRIPTION.
         *
         * Si algo falla:
         *
         * rollback de todos sus
         * bonus/tickets/log.
         */
        const transaction =
            await User
                .sequelize
                .transaction();

        try {
            console.log("");
            console.log(
                "------------------------------------------------------------"
            );

            console.log(
                (
                    `Subscription #${subscriptionId} | ` +
                    `DNI ${group.dni}`
                )
            );

            /* ======================================================
               LOCK SUBSCRIPTION
            ====================================================== */

            const subscription =
                await Subscription.findByPk(
                    subscriptionId,
                    {
                        include: [
                            {
                                model:
                                    Plan,

                                as:
                                    "plan",

                                required:
                                    true,
                            },
                        ],

                        transaction,

                        lock:
                            transaction
                                .LOCK.UPDATE,
                    }
                );

            if (!subscription) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId} ` +
                        `no existe.`
                    )
                );
            }

            /* ======================================================
               REVALIDACIÓN COMPLETA
            ====================================================== */

            const evaluation =
                evaluateSubscription({
                    subscription,

                    eventStartAt:
                        audit.eventStartAt,

                    eventEndAt:
                        audit.eventEndAt,
                });

            if (
                !evaluation
                    .qualifiesForEvent
            ) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId}: ` +
                        `no califica para evento ${EVENT_ID}. ` +
                        `La suscripción no estuvo vigente ` +
                        `antes/hasta el cierre del evento.`
                    )
                );
            }

            if (
                !evaluation
                    .paymentValidated
            ) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId}: ` +
                        `paymentValidated=false.`
                    )
                );
            }

            if (
                !evaluation
                    .validLimit
            ) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId}: ` +
                        `duplicationLimit inválido.`
                    )
                );
            }

            if (
                !evaluation
                    .logAudit
                    .valid
            ) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId}: ` +
                        `eventos no permitidos en duplicationLog: ` +
                        evaluation
                            .logAudit
                            .invalidEvents
                            .join(", ")
                    )
                );
            }

            if (
                !evaluation
                    .counterMatches
            ) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId}: ` +
                        `duplicationUsed=${evaluation.storedUsed} ` +
                        `pero eventos APPLIED=${evaluation.realUsed}.`
                    )
                );
            }

            /*
             * Si 39 NO estaba usado,
             * debe quedar capacidad.
             */
            if (
                !evaluation
                    .event39Used &&
                evaluation.realUsed >=
                evaluation.duplicationLimit
            ) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId}: ` +
                        `límite agotado ` +
                        `${evaluation.realUsed}/` +
                        `${evaluation.duplicationLimit}.`
                    )
                );
            }

            /* ======================================================
               PROCESAR COMPRAS ORIGINALES
            ====================================================== */

            const sourceResults =
                [];

            for (
                const sourceEntry of
                group.sourceEntries
            ) {
                const originalUser =
                    await User.findByPk(
                        sourceEntry
                            .originalUserId,
                        {
                            transaction,

                            lock:
                                transaction
                                    .LOCK.UPDATE,
                        }
                    );

                if (!originalUser) {
                    throw new Error(
                        (
                            `Compra origen #` +
                            `${sourceEntry.originalUserId} ` +
                            `ya no existe.`
                        )
                    );
                }

                /*
                 * EVENTO
                 */
                if (
                    Number(
                        originalUser.eventId
                    ) !== EVENT_ID
                ) {
                    throw new Error(
                        (
                            `User #${originalUser.id}: ` +
                            `eventId incorrecto.`
                        )
                    );
                }

                /*
                 * ORIGINAL
                 */
                if (
                    originalUser
                        .isSubscriptionBonus ===
                    true
                ) {
                    throw new Error(
                        (
                            `User #${originalUser.id}: ` +
                            `es bonus, no compra origen.`
                        )
                    );
                }

                /*
                 * MANUALES NO ENTRAN
                 */
                if (
                    !hasPaymentReceipt(
                        originalUser
                    )
                ) {
                    throw new Error(
                        (
                            `User #${originalUser.id}: ` +
                            `compra manual detectada ` +
                            `durante ejecución.`
                        )
                    );
                }

                /*
                 * DNI
                 */
                if (
                    normalizeDni(
                        originalUser.dni
                    ) !==
                    group.dni
                ) {
                    throw new Error(
                        (
                            `User #${originalUser.id}: ` +
                            `DNI cambió desde la auditoría.`
                        )
                    );
                }

                /* ====================================================
                   BONUS EXISTENTE
                ==================================================== */

                const existing =
                    await getExistingBonusResult({
                        originalUser,

                        transaction,

                        lock:
                            true,
                    });

                if (
                    existing.exists
                ) {
                    if (
                        !existing.valid
                    ) {
                        throw new Error(
                            existing.reason
                        );
                    }

                    sourceResults.push(
                        existing.result
                    );

                    existingBonusUsers++;

                    console.log(
                        (
                            ` = Origen #${originalUser.id}` +
                            ` -> Bonus #${existing.result.bonusUserId}` +
                            ` YA EXISTÍA` +
                            ` | ${existing.result.quantity} tickets`
                        )
                    );

                    continue;
                }

                /* ====================================================
                   CREAR BONUS + RAFFLE NUMBERS
                ==================================================== */

                const created =
                    await createBonusForSourceUser({
                        originalUser,

                        subscription,

                        plan:
                            subscription.plan,

                        duplicationLimit:
                            evaluation
                                .duplicationLimit,

                        currentUsed:
                            evaluation.realUsed,

                        duplicationLog:
                            evaluation
                                .duplicationLog,

                        transaction,
                    });

                sourceResults.push(
                    created
                );

                createdBonusUsers++;

                createdTickets +=
                    created.quantity;

                console.log(
                    (
                        ` ✓ Origen #${created.originalUserId}` +
                        ` -> Bonus #${created.bonusUserId}` +
                        ` | ${created.quantity} tickets` +
                        ` | assignment ` +
                        `${created.assignmentId || "-"}`
                    )
                );
            }

            /* ======================================================
               VALIDAR QUE TODAS LAS COMPRAS FUERON PROCESADAS
            ====================================================== */

            if (
                sourceResults.length !==
                group
                    .sourceEntries
                    .length
            ) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId}: ` +
                        `sources=${group.sourceEntries.length}, ` +
                        `results=${sourceResults.length}.`
                    )
                );
            }

            if (
                sourceResults.length ===
                0
            ) {
                throw new Error(
                    (
                        `Subscription #${subscriptionId}: ` +
                        `no existen compras con comprobante ` +
                        `para registrar.`
                    )
                );
            }

            /* ======================================================
               REGISTRAR EVENTO 39
            ====================================================== */

            const usage =
                await registerEvent39Usage({
                    event:
                        audit.event,

                    subscription,

                    sourceResults,

                    transaction,
                });

            /* ======================================================
               COMMIT
            ====================================================== */

            await transaction.commit();

            processedSubscriptions++;

            if (
                usage
                    .alreadyRegistered
            ) {
                console.log(
                    (
                        ` ✓ Subscription #${subscriptionId} completa. ` +
                        `Evento ${EVENT_ID} ya estaba APPLIED. ` +
                        `NO se consumió otro uso.`
                    )
                );
            } else {
                console.log(
                    (
                        ` ✓ Subscription #${subscriptionId} completa. ` +
                        `duplicationUsed=` +
                        `${usage.duplicationUsed}/` +
                        `${usage.duplicationLimit}`
                    )
                );
            }
        } catch (error) {
            /*
             * ROLLBACK DE LA SUBSCRIPTION
             */
            if (
                !transaction.finished
            ) {
                await transaction.rollback();
            }

            console.error("");
            console.error(
                "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
            );

            console.error(
                (
                    ` ERROR SUBSCRIPTION #${subscriptionId}`
                )
            );

            console.error(
                " ROLLBACK COMPLETO DE ESTA SUBSCRIPTION"
            );

            console.error(
                "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
            );

            console.error(
                error
            );

            /*
             * Paramos todo el script.
             *
             * Las Subscriptions anteriores
             * ya confirmadas permanecen,
             * pero esta se revierte completamente.
             *
             * Al volver a ejecutar el script,
             * la idempotencia detectará las anteriores.
             */
            throw error;
        }
    }

    console.log("");
    console.log(
        "============================================================"
    );
    console.log(
        " EJECUCIÓN FINALIZADA"
    );
    console.log(
        "============================================================"
    );

    console.log("");

    console.log(
        `Subscriptions procesadas:      ${processedSubscriptions}`
    );

    console.log(
        `Users bonus NUEVOS:            ${createdBonusUsers}`
    );

    console.log(
        `Bonus existentes reutilizados: ${existingBonusUsers}`
    );

    console.log(
        `RaffleNumbers NUEVOS:          ${createdTickets}`
    );
}

/* ============================================================
   POST AUDITORÍA
============================================================ */

async function postAudit() {
    console.log("");
    console.log(
        "============================================================"
    );
    console.log(
        ` POST AUDITORÍA EVENTO ${EVENT_ID}`
    );
    console.log(
        "============================================================"
    );

    /* ========================================================
       ORIGINALES
    ======================================================== */

    const originalUsers =
        await User.findAll({
            where: {
                eventId:
                    EVENT_ID,

                [Op.or]: [
                    {
                        isSubscriptionBonus:
                            false,
                    },
                    {
                        isSubscriptionBonus:
                            null,
                    },
                ],
            },

            attributes: [
                "id",
                "dni",
                "ticketsBought",
                "paymentImage",
            ],
        });

    /* ========================================================
       BONUS
    ======================================================== */

    const bonusUsers =
        await User.findAll({
            where: {
                eventId:
                    EVENT_ID,

                isSubscriptionBonus:
                    true,
            },

            attributes: [
                "id",
                "dni",
                "ticketsBought",
                "subscriptionBonusOfUserId",
            ],
        });

    const bonusBySource =
        new Map();

    for (
        const bonus of
        bonusUsers
    ) {
        const sourceId =
            Number(
                bonus
                    .subscriptionBonusOfUserId
            );

        if (
            !bonusBySource
                .has(sourceId)
        ) {
            bonusBySource.set(
                sourceId,
                []
            );
        }

        bonusBySource
            .get(sourceId)
            .push(
                bonus
            );
    }

    let duplicateBonusProblems =
        0;

    let bonusTicketProblems =
        0;

    let manualBonusProblems =
        0;

    let subscriptionLogProblems =
        0;

    let totalBonusTickets =
        0;

    let totalAssignedNumbers =
        0;

    const problems =
        [];

    /* ========================================================
       VERIFICAR CADA BONUS USER
    ======================================================== */

    for (
        const bonus of
        bonusUsers
    ) {
        const expected =
            Number(
                bonus.ticketsBought ||
                0
            );

        totalBonusTickets +=
            expected;

        const assignedTickets =
            await RaffleNumber.findAll({
                where: {
                    eventId:
                        EVENT_ID,

                    userId:
                        bonus.id,

                    status:
                        "ASSIGNED",
                },

                attributes: [
                    "id",
                    "number",
                    "assignmentId",
                ],
            });

        totalAssignedNumbers +=
            assignedTickets.length;

        if (
            assignedTickets.length !==
            expected
        ) {
            bonusTicketProblems++;

            problems.push({
                Tipo:
                    "RAFFLE_COUNT",

                User:
                    bonus.id,

                DNI:
                    bonus.dni,

                Esperado:
                    expected,

                Encontrado:
                    assignedTickets.length,
            });
        }
    }

    /* ========================================================
       BONUS DUPLICADOS
    ======================================================== */

    for (
        const [
            sourceId,
            bonuses
        ] of
        bonusBySource.entries()
    ) {
        if (
            bonuses.length >
            1
        ) {
            duplicateBonusProblems++;

            problems.push({
                Tipo:
                    "BONUS_DUPLICADO",

                User:
                    sourceId,

                DNI:
                    bonuses[0]?.dni ||
                    "-",

                Esperado:
                    1,

                Encontrado:
                    bonuses.length,
            });
        }
    }

    /* ========================================================
       MANUALES NO DEBEN TENER BONUS
    ======================================================== */

    for (
        const original of
        originalUsers
    ) {
        if (
            hasPaymentReceipt(
                original
            )
        ) {
            continue;
        }

        const bonuses =
            bonusBySource.get(
                Number(
                    original.id
                )
            ) || [];

        if (
            bonuses.length >
            0
        ) {
            manualBonusProblems++;

            problems.push({
                Tipo:
                    "MANUAL_CON_BONUS",

                User:
                    original.id,

                DNI:
                    original.dni,

                Esperado:
                    0,

                Encontrado:
                    bonuses.length,
            });
        }
    }

    /* ========================================================
       DUPLICATION LOG
    ======================================================== */

    const subscriptions =
        await Subscription.findAll();

    let subscriptionsEvent39 =
        0;

    for (
        const subscription of
        subscriptions
    ) {
        const log =
            normalizeDuplicationLog(
                subscription
                    .duplicationLog
            );

        const appliedEvents =
            getAppliedEventIds(
                log
            );

        if (
            !appliedEvents.includes(
                EVENT_ID
            )
        ) {
            continue;
        }

        subscriptionsEvent39++;

        /*
         * Evento 39 debe aparecer
         * APPLIED exactamente una vez.
         */
        const count39 =
            log.filter(
                entry =>
                (
                    isAppliedUsage(
                        entry
                    ) &&
                    Number(
                        entry?.eventId
                    ) ===
                    EVENT_ID
                )
            ).length;

        if (
            count39 !==
            1
        ) {
            subscriptionLogProblems++;

            problems.push({
                Tipo:
                    "EVENTO39_LOG_COUNT",

                User:
                    `Subscription ${subscription.id}`,

                DNI:
                    "-",

                Esperado:
                    1,

                Encontrado:
                    count39,
            });
        }

        /*
         * duplicationUsed debe coincidir
         * con EVENTOS únicos APPLIED.
         */
        const storedUsed =
            Number(
                subscription
                    .duplicationUsed ||
                0
            );

        if (
            storedUsed !==
            appliedEvents.length
        ) {
            subscriptionLogProblems++;

            problems.push({
                Tipo:
                    "DUPLICATION_USED",

                User:
                    `Subscription ${subscription.id}`,

                DNI:
                    "-",

                Esperado:
                    appliedEvents.length,

                Encontrado:
                    storedUsed,
            });
        }
    }

    /* ========================================================
       RESUMEN POST
    ======================================================== */

    console.log("");

    console.log(
        `Users bonus evento39:          ${bonusUsers.length}`
    );

    console.log(
        `Tickets declarados bonus:      ${totalBonusTickets}`
    );

    console.log(
        `RaffleNumbers ASSIGNED:        ${totalAssignedNumbers}`
    );

    console.log("");

    console.log(
        `Subscriptions con evento39:    ${subscriptionsEvent39}`
    );

    console.log("");

    console.log(
        `Bonus duplicados por source:   ${duplicateBonusProblems}`
    );

    console.log(
        `Errores cantidad tickets:      ${bonusTicketProblems}`
    );

    console.log(
        `Compras manuales con bonus:    ${manualBonusProblems}`
    );

    console.log(
        `Errores duplicationLog:        ${subscriptionLogProblems}`
    );

    console.log("");

    if (
        problems.length >
        0
    ) {
        console.log(
            "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
        );

        console.log(
            (
                ` POST AUDITORÍA: ` +
                `${problems.length} PROBLEMA(S)`
            )
        );

        console.log(
            "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
        );

        console.table(
            problems
        );
    } else {
        console.log(
            "✓ POST AUDITORÍA CORRECTA."
        );

        console.log(
            "✓ Todos los bonus tienen la cantidad exacta de RaffleNumbers."
        );

        console.log(
            "✓ Ninguna compra manual recibió bonus."
        );

        console.log(
            `✓ Evento ${EVENT_ID} aparece una sola vez por Subscription.`
        );

        console.log(
            "✓ duplicationUsed coincide con los eventos APPLIED."
        );

        console.log(
            "✓ Tickets declarados y RaffleNumbers asignados coinciden."
        );
    }
}

/* ============================================================
   MAIN
============================================================ */

async function main() {
    try {
        /* ======================================================
           1. AUDITORÍA
        ====================================================== */

        const audit =
            await analyze();

        /* ======================================================
           2. BLOQUEAR SI HAY PROBLEMAS
        ====================================================== */

        if (
            audit.blockingIssues >
            0
        ) {
            console.log("");
            console.log(
                "EJECUCIÓN BLOQUEADA."
            );

            console.log(
                "No se modificó la base de datos."
            );

            return;
        }

        /* ======================================================
           3. NADA PENDIENTE
        ====================================================== */

        if (
            audit
                .executableBySubscription
                .size === 0
        ) {
            console.log("");
            console.log(
                "No existen operaciones pendientes."
            );

            console.log(
                (
                    `El evento ${EVENT_ID} ya está completo ` +
                    `o no existen usuarios elegibles.`
                )
            );

            return;
        }

        /* ======================================================
           4. DRY RUN
        ====================================================== */

        if (
            FORCE_DRY_RUN ===
            true
        ) {
            console.log("");
            console.log(
                "FORCE_DRY_RUN=true"
            );

            console.log(
                "No se realizó ninguna modificación."
            );

            return;
        }

        /* ======================================================
           5. CONFIRMACIÓN MANUAL
        ====================================================== */

        const confirmed =
            await askConfirmation(
                audit
            );

        if (!confirmed) {
            console.log("");
            console.log(
                "OPERACIÓN CANCELADA."
            );

            console.log(
                "No se modificó la base de datos."
            );

            return;
        }

        /* ======================================================
           6. EJECUTAR
        ====================================================== */

        await execute(
            audit
        );

        /* ======================================================
           7. POST AUDITORÍA
        ====================================================== */

        await postAudit();
    } catch (error) {
        console.error("");
        console.error(
            "============================================================"
        );

        console.error(
            " ERROR GENERAL"
        );

        console.error(
            "============================================================"
        );

        console.error(
            error
        );

        process.exitCode =
            1;
    } finally {
        try {
            await User
                .sequelize
                .close();
        } catch (error) {
            console.error(
                "Error cerrando Sequelize:",
                error.message
            );
        }
    }
}

/* ============================================================
   START
============================================================ */

main();