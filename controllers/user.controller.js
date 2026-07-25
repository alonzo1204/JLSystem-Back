const User = require("../models/user");
const Event = require("../models/event");
const RaffleNumber = require("../models/RaffleNumber");

const {
  sendEntryQrEmail,
  sendRaffleTicketsEmail,
} = require("../utils/emailHelper");


// ======================================================
// CREAR USUARIO / TRANSACCIÓN
// ======================================================
//
// LEGACY:
// - Crea la transacción normalmente.
// - NO asigna números aquí.
// - Los números se generan posteriormente mediante
//   generateRaffleNumbers().
//
// INCREMENTAL_POOL:
// - Crea la transacción normalmente.
// - NO asigna tickets todavía.
// - La asignación ocurre únicamente cuando:
//
//      status: false -> true
//
//   dentro de exports.update.
//
// ======================================================

exports.create = async (req, res) => {
  try {

    const {
      eventId,
      amountPaid = 0,
      partialAmountPaid = 0,
      dni,
    } = req.body;


    // ==================================================
    // 1. OBTENER EVENTO
    // ==================================================

    const event =
      await Event.findByPk(
        eventId,
        {
          attributes: [
            "id",
            "eventCode",
            "price",
            "ticketCount",
            "status",
            "raffleMode",
          ],
        }
      );


    if (!event) {
      return res
        .status(404)
        .json({
          error:
            "Evento no encontrado",
        });
    }


    if (!event.status) {
      return res
        .status(400)
        .json({
          error:
            "El evento ha culminado y ya no permite nuevos registros.",
        });
    }


    // ==================================================
    // 2. DATOS DEL EVENTO
    // ==================================================

    const ticketPrice =
      Number(
        event.price
      );


    const eventCapacity =
      Number(
        event.ticketCount
      );


    const fullPayment =
      Number(
        amountPaid || 0
      );


    const partialPayment =
      Number(
        partialAmountPaid || 0
      );


    if (
      !Number.isFinite(
        ticketPrice
      ) ||
      ticketPrice <= 0
    ) {
      return res
        .status(400)
        .json({
          error:
            "El precio del ticket del evento no es válido.",
        });
    }


    if (
      !Number.isFinite(
        fullPayment
      ) ||
      fullPayment < 0
    ) {
      return res
        .status(400)
        .json({
          error:
            "amountPaid inválido.",
        });
    }


    if (
      !Number.isFinite(
        partialPayment
      ) ||
      partialPayment < 0
    ) {
      return res
        .status(400)
        .json({
          error:
            "partialAmountPaid inválido.",
        });
    }


    // ==================================================
    // 3. CALCULAR TICKETS
    // ==================================================

    let ticketsBought = 0;

    let hasPaid = false;

    let finalAmountPaid =
      fullPayment;


    // ==================================================
    // PAGO COMPLETO
    // ==================================================

    if (
      fullPayment > 0
    ) {

      ticketsBought =
        Math.floor(
          fullPayment /
          ticketPrice
        );


      hasPaid =
        ticketsBought > 0;
    }


    // ==================================================
    // PAGO PARCIAL
    // ==================================================

    else if (
      partialPayment > 0 &&
      dni
    ) {

      const totalBefore =
        Number(
          (
            await User.sum(
              "partialAmountPaid",
              {
                where: {
                  dni,
                  eventId,
                },
              }
            )
          ) || 0
        );


      const totalAfter =
        totalBefore +
        partialPayment;


      // ================================================
      // LEGACY
      // ================================================
      //
      // Conservamos la lógica anterior.
      //
      // ================================================

      if (
        event.raffleMode !==
        "INCREMENTAL_POOL"
      ) {

        const isNewCycle =
          totalBefore %
          ticketPrice ===
          0;


        const hasCompletedCycle =
          totalAfter %
          ticketPrice ===
          0;


        if (
          isNewCycle
        ) {
          ticketsBought = 1;
        }


        if (
          hasCompletedCycle
        ) {

          hasPaid = true;

          finalAmountPaid =
            ticketPrice;

        } else {

          hasPaid = false;

          finalAmountPaid = 0;
        }
      }


      // ================================================
      // INCREMENTAL_POOL
      // ================================================
      //
      // Solamente contamos tickets que realmente
      // terminaron de pagarse.
      //
      // ================================================

      else {

        const completedBefore =
          Math.floor(
            totalBefore /
            ticketPrice
          );


        const completedAfter =
          Math.floor(
            totalAfter /
            ticketPrice
          );


        ticketsBought =
          completedAfter -
          completedBefore;


        hasPaid =
          ticketsBought > 0;


        if (
          hasPaid
        ) {

          finalAmountPaid =
            ticketsBought *
            ticketPrice;

        } else {

          finalAmountPaid = 0;
        }
      }
    }


    // ==================================================
    // 4. VALIDAR CAPACIDAD COMERCIAL DEL EVENTO
    // ==================================================

    const sold =
      Number(
        (
          await User.sum(
            "ticketsBought",
            {
              where: {
                eventId,
              },
            }
          )
        ) || 0
      );


    if (
      ticketsBought > 0 &&
      sold +
      ticketsBought >
      eventCapacity
    ) {

      const remaining =
        Math.max(
          eventCapacity -
          sold,
          0
        );


      return res
        .status(400)
        .json({
          error:
            `Solo quedan ${remaining} ticket(s) disponibles`,
        });
    }


    // ==================================================
    // 5. GENERAR / RECUPERAR CODE
    // ==================================================

    let code;


    if (dni) {

      const firstTx =
        await User.findOne({
          where: {
            dni,
          },

          order: [
            [
              "createdAt",
              "ASC",
            ],
          ],

          attributes: [
            "code",
          ],
        });


      code =
        firstTx?.code ||
        generateCode();

    } else {

      code =
        generateCode();
    }


    // ==================================================
    // 6. CREAR TRANSACCIÓN / USER
    // ==================================================
    //
    // IMPORTANTE:
    //
    // Aquí NO se asignan tickets.
    //
    // Aunque:
    //
    // hasPaid = true
    // ticketsBought > 0
    //
    // todavía esperamos la validación:
    //
    // status false -> true
    //
    // ==================================================

    const user =
      await User.create({
        ...req.body,

        amountPaid:
          finalAmountPaid,

        code,

        ticketsBought,

        hasPaid,
      });


    // ==================================================
    // 7. RESPUESTA
    // ==================================================

    const plainUser =
      user.toJSON();


    plainUser.eventCode =
      event.eventCode;


    plainUser.raffleMode =
      event.raffleMode;


    delete plainUser.eventId;


    return res
      .status(201)
      .json(
        plainUser
      );

  } catch (err) {

    console.error(
      "Error create user:",
      err
    );


    return res
      .status(400)
      .json({
        error:
          "Error al registrar usuario",

        details:
          err.message,
      });
  }
};


// ======================================================
// UTILIDAD PARA GENERAR CODE
// ======================================================

function generateCode() {

  return Math.random()
    .toString(36)
    .slice(2, 8)
    .toUpperCase();
}


// ======================================================
// LISTAR TODOS
// ======================================================

exports.findAll =
  async (_, res) => {

    try {

      const users =
        await User.findAll({
          include: [
            "event",
          ],

          order: [
            [
              "id",
              "ASC",
            ],
          ],
        });


      return res.json(
        users
      );

    } catch (error) {

      console.error(
        "Error findAll users:",
        error
      );


      return res
        .status(500)
        .json({
          error:
            "Error obteniendo usuarios",

          details:
            error.message,
        });
    }
  };


// ======================================================
// BUSCAR UNO
// ======================================================

exports.findOne =
  async (req, res) => {

    try {

      const user =
        await User.findByPk(
          req.params.id,
          {
            include: [
              "event",
            ],
          }
        );


      if (!user) {

        return res
          .status(404)
          .json({
            msg:
              "Not found",
          });
      }


      return res.json(
        user
      );

    } catch (error) {

      console.error(
        "Error findOne user:",
        error
      );


      return res
        .status(500)
        .json({
          error:
            "Error obteniendo usuario",

          details:
            error.message,
        });
    }
  };


// ======================================================
// ACTUALIZAR / VALIDAR TRANSACCIÓN
// ======================================================
//
// ESTE ES EL PUNTO DE ASIGNACIÓN.
//
// Únicamente:
//
// status false -> true
//
// Si:
//
// raffleMode = INCREMENTAL_POOL
//
// entonces:
//
// 1. Actualiza User.
// 2. Asigna tickets.
// 3. COMMIT.
// 4. Envía correo.
//
// LEGACY:
// NO asigna tickets aquí.
//
// ======================================================

exports.update =
  async (req, res) => {

    const transaction =
      await User
        .sequelize
        .transaction();


    let transactionCommitted =
      false;


    try {

      const userId =
        Number(
          req.params.id
        );


      if (
        !Number.isInteger(
          userId
        ) ||
        userId <= 0
      ) {

        await transaction.rollback();


        return res
          .status(400)
          .json({
            error:
              "ID de usuario inválido",
          });
      }


      // ==================================================
      // 1. OBTENER Y BLOQUEAR USER
      // ==================================================

      const user =
        await User.findByPk(
          userId,
          {
            transaction,

            lock:
              transaction.LOCK.UPDATE,
          }
        );


      if (!user) {

        await transaction.rollback();


        return res
          .status(404)
          .json({
            msg:
              "Not found",
          });
      }


      // ==================================================
      // 2. ESTADO ANTERIOR
      // ==================================================

      const wasValidated =
        user.status === true;


      // ==================================================
      // 3. NORMALIZAR STATUS DEL REQUEST
      // ==================================================

      const updatePayload = {
        ...req.body,
      };


      const hasStatusField =
        Object.prototype
          .hasOwnProperty
          .call(
            req.body,
            "status"
          );


      if (
        hasStatusField
      ) {

        updatePayload.status =
          req.body.status === true ||
          req.body.status === "true" ||
          req.body.status === 1 ||
          req.body.status === "1";
      }


      // ==================================================
      // 4. DETECTAR TRANSICIÓN REAL
      // ==================================================

      const wantsValidation =
        hasStatusField &&
        updatePayload.status ===
        true;


      const isValidationTransition =
        !wasValidated &&
        wantsValidation;


      // ==================================================
      // 5. OBTENER EVENTO
      // ==================================================

      const event =
        await Event.findByPk(
          user.eventId,
          {
            attributes: [
              "id",
              "name",
              "eventCode",

              "raffleMode",
              "raffleStatus",

              "raffleCurrentCapacity",

              "raffleMaxSuggested",

              "autoTicketAssignment",
            ],

            transaction,

            lock:
              transaction.LOCK.UPDATE,
          }
        );


      if (!event) {

        throw new Error(
          "Evento asociado no encontrado."
        );
      }


      // ==================================================
      // 6. ACTUALIZAR USER
      // ==================================================

      await user.update(
        updatePayload,
        {
          transaction,
        }
      );


      // ==================================================
      // 7. ASIGNACIÓN DE TICKETS
      // ==================================================

      let raffleAssignment =
        null;


      if (
        isValidationTransition &&
        event.raffleMode ===
        "INCREMENTAL_POOL" &&
        event.autoTicketAssignment !==
        false
      ) {

        const quantity =
          Number(
            user.ticketsBought ||
            0
          );


        // ================================================
        // HAY TICKETS PARA ASIGNAR
        // ================================================

        if (
          Number.isInteger(
            quantity
          ) &&
          quantity > 0
        ) {

          // ==============================================
          // VERIFICAR SI YA TIENE TICKETS
          // ==============================================

          const alreadyAssigned =
            await RaffleNumber.count({
              where: {

                eventId:
                  user.eventId,

                userId:
                  user.id,

                status:
                  "ASSIGNED",
              },

              transaction,
            });


          // ==============================================
          // TODAVÍA NO TIENE
          // ==============================================

          if (
            alreadyAssigned ===
            0
          ) {

            /*
             * Require diferido.
             *
             * raffleNumber.controller.js importa User,
             * así evitamos dependencia circular.
             */

            const {
              assignAvailableTicketsToUser,
            } =
              require(
                "./raffleNumber.controller"
              );


            if (
              typeof assignAvailableTicketsToUser !==
              "function"
            ) {

              throw new Error(
                "assignAvailableTicketsToUser no está disponible en raffleNumber.controller.js"
              );
            }


            raffleAssignment =
              await assignAvailableTicketsToUser(
                user,
                quantity,
                transaction
              );

          } else {

            // ============================================
            // YA TIENE TICKETS
            // ============================================

            const existingTickets =
              await RaffleNumber.findAll({
                where: {

                  eventId:
                    user.eventId,

                  userId:
                    user.id,

                  status:
                    "ASSIGNED",
                },

                attributes: [
                  "number",
                  "sequence",
                  "assignmentId",
                ],

                order: [
                  [
                    "sequence",
                    "ASC",
                  ],
                ],

                transaction,
              });


            raffleAssignment = {

              skipped:
                true,

              reason:
                "ALREADY_ASSIGNED",

              assignmentId:
                existingTickets[0]
                  ?.assignmentId ||
                null,

              assignedCount:
                existingTickets.length,

              tickets:
                existingTickets.map(
                  ticket =>
                    ticket.number
                ),
            };
          }

        } else {

          // ==============================================
          // VALIDADO PERO SIN TICKETS A ASIGNAR
          // ==============================================

          raffleAssignment = {

            skipped:
              true,

            reason:
              "NO_TICKETS_TO_ASSIGN",

            assignedCount:
              0,

            tickets:
              [],
          };
        }
      }


      // ==================================================
      // 8. COMMIT
      // ==================================================
      //
      // MUY IMPORTANTE:
      //
      // El correo NO se envía antes de esto.
      //
      // ==================================================

      await transaction.commit();


      transactionCommitted =
        true;


      // ==================================================
      // 9. ENVÍO DE EMAIL DE TICKETS
      // ==================================================

      let raffleEmail = {

        attempted:
          false,

        sent:
          false,

        recipients:
          [],

        error:
          null,
      };


      /*
       * Solamente enviamos correo cuando:
       *
       * - fue una nueva validación;
       * - es POOL;
       * - realmente se asignaron tickets;
       * - NO fue un skip.
       */

      if (
        isValidationTransition &&
        event.raffleMode ===
        "INCREMENTAL_POOL" &&
        raffleAssignment &&
        raffleAssignment.skipped ===
        false &&
        raffleAssignment.assignedCount >
        0
      ) {

        raffleEmail.attempted =
          true;


        try {

          // ==============================================
          // 9.1 TODOS LOS EMAILS DEL DNI EN EL EVENTO
          // ==============================================

          const emailRows =
            await User.findAll({
              where: {

                eventId:
                  user.eventId,

                dni:
                  user.dni,
              },

              attributes: [
                "email",
              ],

              raw:
                true,
            });


          // ==============================================
          // 9.2 ELIMINAR DUPLICADOS
          // ==============================================

          const emails =
            [
              ...new Set(
                emailRows
                  .map(
                    row =>
                      row.email
                        ?.trim()
                  )
                  .filter(Boolean)
              ),
            ];


          raffleEmail.recipients =
            emails;


          // ==============================================
          // 9.3 SIN CORREOS
          // ==============================================

          if (
            emails.length ===
            0
          ) {

            raffleEmail.error =
              "El usuario no tiene correos registrados.";

          } else {

            // ============================================
            // 9.4 DATOS DEL PARTICIPANTE
            // ============================================

            const fullName =
              `${user.firstName || ""} ${user.lastName || ""}`
                .trim();


            // ============================================
            // 9.5 ENVIAR EMAIL
            // ============================================

            const sent =
              await sendRaffleTicketsEmail({

                emails,

                fullName,

                dni:
                  user.dni,

                eventName:
                  event.name,

                tickets:
                  raffleAssignment
                    .tickets,
              });


            raffleEmail.sent =
              sent === true;


            if (!sent) {

              raffleEmail.error =
                "No se pudo enviar el correo con los números de rifa.";
            }
          }

        } catch (emailError) {

          /*
           * NO lanzar error.
           *
           * La transacción ya está COMMIT.
           *
           * Si Gmail falla:
           *
           * status permanece true
           * tickets permanecen ASSIGNED
           */

          console.error(
            "Error enviando correo de tickets:",
            emailError
          );


          raffleEmail.error =
            emailError.message;
        }
      }


      // ==================================================
      // 10. RESPUESTA
      // ==================================================

      const response = {

        msg:
          "Updated",

        user:
          user.toJSON(),

        raffleMode:
          event.raffleMode,
      };


      // ================================================
      // INFORMACIÓN POOL
      // ================================================

      if (
        isValidationTransition &&
        event.raffleMode ===
        "INCREMENTAL_POOL"
      ) {

        response.raffleAssignment =
          raffleAssignment;


        response.raffleEmail =
          raffleEmail;
      }


      return res.json(
        response
      );

    } catch (err) {

      // ==================================================
      // ROLLBACK
      // ==================================================
      //
      // Solamente si todavía NO hubo commit.
      //
      // ==================================================

      if (
        !transactionCommitted &&
        !transaction.finished
      ) {

        await transaction.rollback();
      }


      console.error(
        "Error update user:",
        err
      );


      return res
        .status(400)
        .json({

          error:
            "Error al actualizar usuario",

          details:
            err.message,
        });
    }
  };


// ======================================================
// ELIMINAR USER
// ======================================================

exports.remove =
  async (req, res) => {

    try {

      const rows =
        await User.destroy({
          where: {
            id:
              req.params.id,
          },
        });


      return rows

        ? res.json({
          msg:
            "Deleted",
        })

        : res
          .status(404)
          .json({
            msg:
              "Not found",
          });

    } catch (error) {

      console.error(
        "Error remove user:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error eliminando usuario",

          details:
            error.message,
        });
    }
  };


// ======================================================
// OBTENER CODE POR DNI
// ======================================================

exports.getCodeByDni =
  async (req, res) => {

    const {
      dni,
    } = req.params;


    try {

      const user =
        await User.findOne({
          where: {
            dni,
          },
        });


      if (!user) {

        return res
          .status(404)
          .json({
            msg:
              "Usuario no encontrado",
          });
      }


      if (!user.status) {

        return res
          .status(403)
          .json({
            msg:
              "Usuario aún no validado",
          });
      }


      return res.json({
        code:
          user.code,
      });

    } catch (err) {

      console.error(
        "Error getCodeByDni:",
        err
      );


      return res
        .status(500)
        .json({
          error:
            err.message,
        });
    }
  };


// ======================================================
// BUSCAR USERS POR EVENT CODE
// ======================================================

exports.findUsersByEventCode =
  async (req, res) => {

    const {
      code,
    } = req.params;


    try {

      const event =
        await Event.findOne({
          where: {
            eventCode:
              code,
          },
        });


      if (!event) {

        return res
          .status(404)
          .json({
            msg:
              "Event not found",
          });
      }


      // ==================================================
      // OBTENER USERS
      // ==================================================

      const users =
        await User.findAll({

          where: {
            eventId:
              event.id,
          },

          include: [
            {
              model:
                Event,

              attributes: [
                "eventCode",
              ],

              as:
                "event",
            },
          ],

          order: [
            [
              "id",
              "DESC",
            ],
          ],
        });


      // ==================================================
      // AGRUPAR POR DNI
      // ==================================================

      const groupMap =
        new Map();


      for (
        const user of users
      ) {

        const dni =
          user.dni;


        if (
          !groupMap.has(
            dni
          )
        ) {

          groupMap.set(
            dni,
            []
          );
        }


        groupMap
          .get(dni)
          .push(user);
      }


      // ==================================================
      // ORDENAR GRUPOS
      // ==================================================

      const sortedGroups =
        [
          ...groupMap.values(),
        ].sort(
          (a, b) => {

            const maxIdA =
              Math.max(
                ...a.map(
                  user =>
                    user.id
                )
              );


            const maxIdB =
              Math.max(
                ...b.map(
                  user =>
                    user.id
                )
              );


            return (
              maxIdB -
              maxIdA
            );
          }
        );


      // ==================================================
      // APLANAR
      // ==================================================

      const sortedUsers =
        sortedGroups.flat();


      // ==================================================
      // FORMATEAR
      // ==================================================

      const result =
        sortedUsers.map(
          user => {

            const {
              event,
              ...rest
            } =
              user.toJSON();


            return {
              ...rest,

              eventCode:
                event
                  ?.eventCode ||
                null,
            };
          }
        );


      return res.json(
        result
      );

    } catch (err) {

      console.error(
        "Error findUsersByEventCode:",
        err
      );


      return res
        .status(500)
        .json({
          error:
            err.message,
        });
    }
  };


// ======================================================
// ENVIAR ENTRADAS QR
// ======================================================
//
// Esta función continúa independiente del sistema
// de correos de números de rifa.
//
// ======================================================

exports.sendQrAccessEmail =
  async (req, res) => {

    try {

      const {
        email,
        fullName,
        eventName,
        customMessage,
        tickets = [],
      } = req.body;


      if (
        !email ||
        !eventName
      ) {

        return res
          .status(400)
          .json({
            error:
              "Datos incompletos",
          });
      }


      if (
        !Array.isArray(
          tickets
        ) ||
        !tickets.length
      ) {

        return res
          .status(400)
          .json({
            error:
              "No hay tickets para enviar",
          });
      }


      const sent =
        await sendEntryQrEmail({

          email,

          fullName,

          eventName,

          customMessage,

          tickets,
        });


      if (!sent) {

        return res
          .status(500)
          .json({
            error:
              "No se pudo enviar el correo",
          });
      }


      return res.json({

        message:
          "Correo enviado correctamente",
      });

    } catch (error) {

      console.error(
        "Error sendQrAccessEmail:",
        error
      );


      return res
        .status(500)
        .json({

          error:
            "Error enviando correo",

          details:
            error.message,
        });
    }
  };