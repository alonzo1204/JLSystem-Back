const { Op } = require("sequelize");

const Event = require("../models/event");
const RaffleNumber = require("../models/RaffleNumber");

const EmailQueueService = require("../services/emailQueue.service");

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
        // Agrupar por DNI
        //--------------------------------------------------

        const groupedUsers = {};

        for (const row of raffleNumbers) {

            if (!groupedUsers[row.dni]) {

                groupedUsers[row.dni] = {

                    dni: row.dni,

                    firstName: row.name,

                    lastName: "",

                    fullName: row.name,

                    emails: [],

                    tickets: []

                };

            }

            //-----------------------------------------
            // Correos
            //-----------------------------------------

            if (

                row.email &&
                !groupedUsers[row.dni].emails.includes(row.email)

            ) {

                groupedUsers[row.dni].emails.push(

                    row.email

                );

            }

            //-----------------------------------------
            // Ticket
            //-----------------------------------------

            groupedUsers[row.dni].tickets.push(

                row.number

            );

        }

        //--------------------------------------------------
        // Convertir a arreglo
        //--------------------------------------------------

        const users = Object.values(groupedUsers);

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