const { Op } = require("sequelize");

const Event = require("../models/event");
const RaffleNumber = require("../models/RaffleNumber");

const Client = require("../models/client");
const ClientDniVerification = require("../models/clientDniVerification");
const User = require("../models/user");
const EmailQueueService = require("../services/emailQueue.service");
const {
    planDeliveries,
    verifiedEmailOf
} = require("../services/ticketRecipients.service");

/**
 * ======================================================
 * INICIAR CAMPAÑA
 * ======================================================
 */
exports.startCampaign = async (req, res) => {

    try {

        const { eventId } = req.body;

        if (!eventId) {

            return res.status(400).json({
                ok: false,
                message: "eventId es obligatorio."
            });

        }

        //--------------------------------------------------
        // Verificar si ya existe una campaña ejecutándose
        //--------------------------------------------------

        if (EmailQueueService.isRunning()) {

            return res.status(409).json({
                ok: false,
                message: "Ya existe una campaña ejecutándose."
            });

        }

        //--------------------------------------------------
        // Evento
        //--------------------------------------------------

        const event = await Event.findByPk(eventId);

        if (!event) {

            return res.status(404).json({
                ok: false,
                message: "Evento no encontrado."
            });

        }

        //--------------------------------------------------
        // Obtener TODOS los tickets
        //--------------------------------------------------

        const raffleNumbers = await RaffleNumber.findAll({

            where: {
                eventId
            },

            order: [
                ["dni", "ASC"],
                ["number", "ASC"]
            ]

        });

        if (!raffleNumbers.length) {

            return res.status(404).json({
                ok: false,
                message: "Este evento no tiene tickets generados."
            });

        }

        //--------------------------------------------------
        // Agrupar por DNI (los números sin asignar no tienen)
        //--------------------------------------------------

        const groups = new Map();

        for (const row of raffleNumbers) {

            if (!row.dni) continue;

            if (!groups.has(row.dni)) groups.set(row.dni, []);

            groups.get(row.dni).push(row);

        }

        //--------------------------------------------------
        // Un envío por dirección: cada una recibe solo los
        // números que le corresponden
        //--------------------------------------------------

        const [clients, bonuses, approvals] = await Promise.all([

            Client.findAll({
                where: { dni: [...groups.keys()], isVerified: true },
                attributes: ["id", "dni", "email", "isVerified"]
            }),

            User.findAll({
                where: { eventId, isSubscriptionBonus: true },
                attributes: ["id"]
            }),

            ClientDniVerification.findAll({
                where: { dni: [...groups.keys()] },
                attributes: ["clientId", "dni"]
            })

        ]);

        const clientByDni = new Map(clients.map((c) => [c.dni, c]));
        const bonusIds = new Set(bonuses.map((b) => b.id));
        const approvedDnis = new Map(approvals.map((a) => [a.dni, a.clientId]));

        const users = [];
        let withheldTickets = 0;

        for (const [dni, rows] of groups) {

            const { deliveries, withheld } = planDeliveries(
                rows.map((row) => ({
                    number: row.number,
                    email: row.email,
                    isBonus: bonusIds.has(row.userId)
                })),
                {
                    email: verifiedEmailOf(clientByDni.get(dni), dni),
                    ownsDni:
                        approvedDnis.has(dni) &&
                        approvedDnis.get(dni) === clientByDni.get(dni)?.id
                }
            );

            withheldTickets += withheld.length;

            const participant = {
                dni,
                firstName: rows[0].name,
                lastName: "",
                fullName: rows[0].name
            };

            for (const { email, tickets } of deliveries) {
                users.push({ ...participant, emails: [email], tickets });
            }

            // La campaña lo contabiliza como participante sin correo
            if (!deliveries.length) {
                users.push({
                    ...participant,
                    emails: [],
                    tickets: rows.map((row) => row.number)
                });
            }

        }

        //--------------------------------------------------
        // Iniciar campaña
        //--------------------------------------------------

        await EmailQueueService.start(

            event,

            users

        );

        //--------------------------------------------------
        // Respuesta
        //--------------------------------------------------

        return res.json({

            ok: true,

            message: "Campaña iniciada correctamente.",

            totalUsers: users.length,

            totalTickets: raffleNumbers.length,

            // Bonus sin un correo verificado al que enviarlos
            withheldTickets,

            event: {

                id: event.id,

                name: event.name

            }

        });

    }
    catch (error) {

        console.error(error);

        return res.status(500).json({

            ok: false,

            message: "Error iniciando campaña.",

            error: error.message

        });

    }

};

/**
 * ======================================================
 * OBTENER PROGRESO
 * ======================================================
 */
exports.getProgress = async (req, res) => {

    try {

        return res.json({

            ok: true,

            data: EmailQueueService.getProgress()

        });

    }
    catch (error) {

        console.error(error);

        return res.status(500).json({

            ok: false,

            message: error.message

        });

    }

};


/**
 * ======================================================
 * PAUSAR CAMPAÑA
 * ======================================================
 */
exports.pauseCampaign = async (req, res) => {

    try {

        EmailQueueService.pause();

        return res.json({

            ok: true,

            message: "Campaña pausada."

        });

    }
    catch (error) {

        console.error(error);

        return res.status(500).json({

            ok: false,

            message: error.message

        });

    }

};


/**
 * ======================================================
 * REANUDAR CAMPAÑA
 * ======================================================
 */
exports.resumeCampaign = async (req, res) => {

    try {

        EmailQueueService.resume();

        return res.json({

            ok: true,

            message: "Campaña reanudada."

        });

    }
    catch (error) {

        console.error(error);

        return res.status(500).json({

            ok: false,

            message: error.message

        });

    }

};


/**
 * ======================================================
 * CANCELAR CAMPAÑA
 * ======================================================
 */
exports.cancelCampaign = async (req, res) => {

    try {

        EmailQueueService.cancel();

        return res.json({

            ok: true,

            message: "Campaña cancelada."

        });

    }
    catch (error) {

        console.error(error);

        return res.status(500).json({

            ok: false,

            message: error.message

        });

    }

};