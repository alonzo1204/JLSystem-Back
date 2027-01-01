const CampaignStorageService = require("./campaignStorage.service");
const CampaignLoggerService = require("./campaignLogger.service");
const crypto = require("node:crypto");
const { Op } = require("sequelize");
const EmailCampaign = require("../models/emailCampaign");
const { sendRaffleTicketsEmail } = require("../utils/emailHelper");

const HEARTBEAT_MS = 15 * 1000;
// Sin señal durante este tiempo, el proceso que enviaba ya no existe
const STALE_MS = 60 * 1000;
const RECOVERY_MS = 30 * 1000;

class EmailQueueService {
    constructor() {
        throw new Error("EmailQueueService is a static class.");
    }

    /**
     * Estado interno
     */
    static running = false;
    static paused = false;
    static cancelled = false;

    static campaign = null;
    static queue = [];

    static currentIndex = 0;

    // Envío en curso: { id, token } de su fila. Un bucle anterior que despierte
    // después de cancelar y reiniciar ve que ya no es el suyo y termina.
    static run = null;

    // Bucle activo: tras cancelar tarda un momento en terminar
    static loop = null;

    /**
     * Guarda el avance. Devuelve false si otro proceso tomó la campaña.
     * Una falla de la base no detiene el envío.
     */
    static async persist(run, values = {}) {
        try {
            const [rows] = await EmailCampaign.update(
                { heartbeatAt: new Date(), ...values },
                { where: { id: run.id, ownerToken: run.token, status: "RUNNING" } }
            );
            return rows === 1;
        } catch (error) {
            console.error("[CAMPAÑA] No se guardó el avance:", error.message);
            return true;
        }
    }

    /**
     * Continúa la campaña que dejó a medias un proceso que ya no responde.
     * Si se cortó durante un envío, solo esa persona puede recibirlo dos veces.
     */
    static async recover(now = new Date()) {
        if (this.running || this.loop) return false;

        const stale = {
            status: "RUNNING",
            heartbeatAt: { [Op.lt]: new Date(now.getTime() - STALE_MS) }
        };
        const row = await EmailCampaign.findOne({ where: stale, order: [["id", "ASC"]] });
        if (!row) return false;

        const token = crypto.randomUUID();
        const [claimed] = await EmailCampaign.update(
            { ownerToken: token, heartbeatAt: new Date() },
            { where: { ...stale, id: row.id, ownerToken: row.ownerToken } }
        );
        if (!claimed || this.running || this.loop) return false;

        this.launch(row, { id: row.id, token });
        return true;
    }

    static startRecoveryWorker() {
        return setInterval(() => {
            this.recover().catch((error) =>
                console.error("[CAMPAÑA] No se pudo retomar:", error.message)
            );
        }, RECOVERY_MS);
    }

    /**
     * Espera
     */
    static sleep(ms) {
        return new Promise((resolve) => {
            setTimeout(resolve, ms);
        });
    }

    /**
     * Formatear milisegundos HH:mm:ss
     */
    static formatDuration(ms) {

        ms = Math.max(0, ms);

        const totalSeconds = Math.floor(ms / 1000);

        const hours = String(Math.floor(totalSeconds / 3600)).padStart(2, "0");

        const minutes = String(
            Math.floor((totalSeconds % 3600) / 60)
        ).padStart(2, "0");

        const seconds = String(
            totalSeconds % 60
        ).padStart(2, "0");

        return `${hours}:${minutes}:${seconds}`;

    }


    /**
 * Actualizar estadísticas generales
 */
    static updateStatistics() {

        if (!this.campaign) return;

        const stats = this.campaign.statistics;

        const now = Date.now();

        stats.elapsedMilliseconds =
            now - stats.startedTimestamp;

        stats.elapsed =
            this.formatDuration(
                stats.elapsedMilliseconds
            );

        if (this.campaign.processed > 0) {

            stats.averageTime = Number(
                (
                    stats.totalProcessingTime /
                    this.campaign.processed /
                    1000
                ).toFixed(2)
            );

        }

        const minutes =
            stats.elapsedMilliseconds / 60000;

        if (minutes > 0) {

            stats.emailsPerMinute = Number(
                (
                    this.campaign.sent /
                    minutes
                ).toFixed(2)
            );

        }

        const remaining =
            this.campaign.pending *
            stats.averageTime *
            1000;

        stats.estimatedRemaining =
            this.formatDuration(remaining);

    }
    /**
     * ¿Hay una campaña ejecutándose?
     */
    static isRunning() {
        return this.running;
    }

    /**
     * Obtener campaña completa
     */
    static getCampaign() {
        return this.campaign;
    }

    /**
     * Información resumida para el frontend
     */
    static getProgress() {
        if (!this.campaign) {
            return null;
        }

        return {
            running: this.running,
            paused: this.paused,
            cancelled: this.cancelled,

            status: this.campaign.status,

            totalUsers: this.campaign.totalUsers,
            processed: this.campaign.processed,
            pending: this.campaign.pending,
            sent: this.campaign.sent,
            failed: this.campaign.failed,

            progress: this.campaign.progress,

            statistics: this.campaign.statistics,

            currentUser: this.campaign.currentUser,

            logs: this.campaign.logs,

            participants: this.campaign.participants,
        };
    }

    /**
     * Iniciar campaña
     */
    static async start(event, users) {
        if (this.running) {
            throw new Error("Ya existe una campaña ejecutándose.");
        }

        // Reserva el turno antes de esperar a la base
        this.running = true;

        let row;
        try {
            await this.loop;
            if (await EmailCampaign.count({ where: { status: "RUNNING" } })) {
                throw new Error(
                    "Hay una campaña interrumpida que se retomará en unos minutos."
                );
            }
            row = await EmailCampaign.create({
                eventId: event.id,
                eventName: event.name,
                queue: users,
                ownerToken: crypto.randomUUID(),
                heartbeatAt: new Date()
            });
        } catch (error) {
            this.running = false;
            throw error;
        }

        return this.launch(row, { id: row.id, token: row.ownerToken });
    }

    /** Pone en marcha la cola de una fila, desde el principio o donde quedó */
    static launch(row, run) {
        const event = { id: row.eventId, name: row.eventName };
        const users = row.queue;

        this.run = run;
        this.running = true;
        this.paused = row.paused;
        this.cancelled = false;
        this.queue = users;

        this.currentIndex = row.position;

        this.campaign = CampaignStorageService.createCampaign(event);
        this.campaign.event = {

            id: event.id,

            name: event.name

        };

        this.campaign.totalUsers = users.length;

        this.campaign.processed = row.position;
        this.campaign.sent = row.sent;
        this.campaign.failed = row.failed;
        this.campaign.paused = row.paused;

        this.campaign.pending = users.length - row.position;

        this.campaign.startedAt = new Date();

        this.campaign.status = "RUNNING";

        CampaignStorageService.saveCampaign(this.campaign);

        CampaignLoggerService.system(
            this.campaign,
            row.position || row.paused ? "Campaña retomada." : "Campaña iniciada.",
            {
                event: event.name,
                eventId: event.id,
                participants: users.length,
                delay: this.campaign.config.delay,
                startedAt: new Date()
            }
        );

        CampaignLoggerService.system(
            this.campaign,
            "Iniciando procesamiento de la cola de correos."
        );

        this.loop = this.processQueue(run)
            .catch((error) =>
                console.error("[CAMPAÑA] Envío interrumpido:", error)
            )
            .finally(() => {
                this.loop = null;
            });

        return this.campaign;
    }

    /**
     * Actualizar progreso
     */
    static updateProgress(currentUser = null) {
        if (!this.campaign) return;

        if (!this.campaign.progress) {
            this.campaign.progress = {};
        }

        this.campaign.progress.percent = Number(
            (
                (this.campaign.processed * 100) /
                this.campaign.totalUsers
            ).toFixed(2)
        );

        this.campaign.progress.progressText =
            `${this.campaign.processed} / ${this.campaign.totalUsers}`;

        this.campaign.progress.remainingUsers =
            this.campaign.pending;

        this.campaign.progress.currentTicketCount =
            this.campaign.currentUser?.tickets ?? 0;

        this.campaign.progress.currentUserName =
            currentUser?.name || null;

        this.campaign.progress.currentEmail =
            currentUser?.emails?.join(", ") || null;

        this.campaign.progress.currentStep =
            "Procesando usuario...";

        CampaignStorageService.saveCampaign(this.campaign);
    }

    /**
     * Pausar campaña
     */
    static pause() {
        if (!this.campaign) return;

        this.paused = true;
        this.campaign.paused = true;
        if (this.run) this.persist(this.run, { paused: true });

        CampaignLoggerService.warning(
            this.campaign,
            "Campaña pausada."
        );

        CampaignStorageService.saveCampaign(this.campaign);
    }

    /**
     * Reanudar campaña
     */
    static resume() {
        if (!this.campaign) return;

        this.paused = false;
        this.campaign.paused = false;
        if (this.run) this.persist(this.run, { paused: false });

        CampaignLoggerService.info(
            this.campaign,
            "Campaña reanudada."
        );

        CampaignStorageService.saveCampaign(this.campaign);
    }

    /**
     * Cancelar campaña
     */
    static cancel() {
        if (!this.campaign || !this.run) return;

        const run = this.run;
        this.run = null;
        this.cancelled = true;
        this.paused = false;
        this.running = false;
        this.campaign.paused = false;

        this.campaign.cancelled = true;
        this.campaign.status = "CANCELLED";

        CampaignLoggerService.error(
            this.campaign,
            "Campaña cancelada."
        );

        CampaignStorageService.saveCampaign(this.campaign);

        return this.persist(run, { status: "CANCELLED", queue: [] });
    }

    /**
     * Finalizar campaña
     */
    static finish() {

        if (!this.campaign) return;

        this.run = null;
        this.running = false;
        this.paused = false;
        this.cancelled = false;

        this.queue = [];
        this.currentIndex = 0;

        // Finalizar campaña
        this.campaign.finishedAt = new Date();
        this.campaign.status = "FINISHED";
        this.campaign.currentUser = null;

        // Finalizar estadísticas
        this.campaign.statistics.finishedTimestamp = Date.now();

        // Actualizar progreso final
        this.campaign.progress.percent = 100;
        this.campaign.progress.currentStep = "Campaña finalizada";
        this.campaign.progress.progressText =
            `${this.campaign.totalUsers} / ${this.campaign.totalUsers}`;
        this.campaign.progress.remainingUsers = 0;
        this.campaign.progress.elapsed =
            this.campaign.statistics.elapsed;

        // Registrar resumen final
        CampaignLoggerService.system(
            this.campaign,
            "Campaña finalizada.",
            {
                inicio: this.campaign.startedAt,
                fin: this.campaign.finishedAt,
                duracion: this.campaign.statistics.elapsed,
                totalParticipantes: this.campaign.totalUsers,
                procesados: this.campaign.processed,
                enviados: this.campaign.sent,
                fallidos: this.campaign.failed,
                promedioSegundos: this.campaign.statistics.averageTime,
                velocidadCorreosMinuto: this.campaign.statistics.emailsPerMinute,
                usuarioMasRapidoMs: this.campaign.statistics.fastest,
                usuarioMasLentoMs: this.campaign.statistics.slowest
            }
        );

        CampaignStorageService.finishCampaign(this.campaign);

        // No limpiar la campaña para que Angular pueda consultar
        // el estado final hasta que inicie una nueva campaña.
        // this.campaign = null;
    }

    /**
 * Procesar toda la cola
 */
    static async processQueue(run) {

        const heartbeat = setInterval(() => this.persist(run), HEARTBEAT_MS);

        try {

            while (this.currentIndex < this.queue.length) {

                while (this.paused && this.run === run) {

                    await this.sleep(1000);

                }

                if (this.run !== run) return;

                // Otro proceso la tomó: aquí ya no se envía nada más
                if (!(await this.persist(run))) {

                    if (this.run === run) {

                        this.run = null;
                        this.running = false;

                    }

                    return;

                }

                if (this.run !== run) return;

                const campaign = this.campaign;

                CampaignLoggerService.info(
                    campaign,
                    `Procesando usuario ${this.currentIndex + 1} de ${this.queue.length}.`,
                    {
                        position: this.currentIndex + 1,
                        total: this.queue.length
                    }
                );

                await this.processUser(this.queue[this.currentIndex]);

                if (this.run !== run) return;

                this.currentIndex++;

                await this.persist(run, {
                    position: this.currentIndex,
                    sent: campaign.sent,
                    failed: campaign.failed
                });

                await this.sleep(this.getDelay());

            }

            if (this.run !== run) return;

            await this.persist(run, { status: "FINISHED", queue: [] });

            if (this.run === run) this.finish();

        } finally {

            clearInterval(heartbeat);

        }

    }

    /**
 * Procesar un usuario
 */
    static async processUser(user) {

        const startedAt = new Date();

        this.campaign.currentUser = {

            dni: user.dni,

            name: user.fullName,

            emails: user.emails,

            tickets: user.tickets?.length ?? 0,

            startedAt: new Date(),

            finishedAt: null,

            elapsed: 0

        };

        CampaignLoggerService.info(
            this.campaign,
            "Información del participante.",
            {
                nombre: user.fullName,
                dni: user.dni,
                correos: user.emails ?? [],
                totalCorreos: user.emails?.length ?? 0,
                totalTickets: user.tickets?.length ?? 0,
                primerTicket: user.tickets?.[0] ?? null,
                ultimoTicket: user.tickets?.[user.tickets.length - 1] ?? null
            }
        );

        this.updateProgress({

            name: this.campaign.currentUser.name,

            emails: user.emails

        });

        // =====================================================
        // VALIDAR QUE EXISTAN CORREOS
        // =====================================================

        if (!user.emails || user.emails.length === 0) {

            this.campaign.failed++;

            this.campaign.processed++;

            this.campaign.pending--;

            const finishedAt = new Date();

            const elapsed =
                finishedAt.getTime() - startedAt.getTime();

            this.campaign.participants.push({

                dni: user.dni,

                name: user.fullName,

                emails: [],

                tickets: user.tickets?.length ?? 0,

                status: "ERROR",

                startedAt,

                finishedAt,

                elapsed,

                error: "El participante no tiene correos registrados."

            });

            CampaignLoggerService.error(

                this.campaign,

                "Participante omitido: no tiene correos registrados.",

                {
                    participante: user.fullName,
                    dni: user.dni
                }

            );

            this.updateStatistics();

            this.updateProgress({

                name: user.fullName,

                emails: []

            });

            return;

        }

        // =====================================================
        // ENVÍO DE CORREO
        // =====================================================


        //------------------------------------
        // AQUÍ irá Gmail
        //------------------------------------

        try {

            await this.sendUser(user);

            this.campaign.sent++;

            const finishedAt = new Date();

            const elapsed =
                finishedAt.getTime() -
                startedAt.getTime();

            this.campaign.participants.push({

                dni: user.dni,

                name: user.fullName,

                emails: user.emails,

                tickets: user.tickets?.length ?? 0,

                status: "SUCCESS",

                startedAt,

                finishedAt,

                elapsed,

                error: null

            });

        }
        catch (ex) {

            this.campaign.failed++;

            const finishedAt = new Date();

            const elapsed =
                finishedAt.getTime() -
                startedAt.getTime();

            if (!this.campaign.errors) {

                this.campaign.errors = [];

            }

            this.campaign.errors.push({

                dni: user.dni,

                emails: user.emails,

                message: ex.message,

                date: finishedAt

            });

            this.campaign.participants.push({

                dni: user.dni,

                name: user.fullName,

                emails: user.emails,

                tickets: user.tickets?.length ?? 0,

                status: "ERROR",

                startedAt,

                finishedAt,

                elapsed,

                error: ex.message

            });

            CampaignLoggerService.error(

                this.campaign,

                ex.message

            );

        }
        finally {

            this.campaign.processed++;

            this.campaign.pending--;

            const elapsed =
                Date.now() - startedAt.getTime();

            CampaignLoggerService.stats(
                this.campaign,
                "Usuario procesado.",
                {
                    participante: user.fullName,
                    tiempoSegundos: Number((elapsed / 1000).toFixed(2)),
                    enviados: this.campaign.sent,
                    fallidos: this.campaign.failed,
                    procesados: this.campaign.processed,
                    pendientes: this.campaign.pending
                }
            );

            this.campaign.currentUser.elapsed =

                elapsed;

            this.campaign.currentUser.finishedAt =

                new Date();

            const stats =

                this.campaign.statistics;

            stats.totalProcessingTime += elapsed;

            if (

                stats.fastest === null ||

                elapsed < stats.fastest

            ) {

                stats.fastest = elapsed;

            }

            if (

                stats.slowest === null ||

                elapsed > stats.slowest

            ) {

                stats.slowest = elapsed;

            }

            this.updateStatistics();

            this.updateProgress({

                name: this.campaign.currentUser.name,

                emails: user.emails

            });

        }

        if (

            this.campaign.processed %

            this.campaign.config.saveEvery === 0

        ) {

            CampaignStorageService.saveCampaign(

                this.campaign

            );

        }

    }

    /**
 * Obtener delay configurado
 */
    static getDelay() {

        return this.campaign?.config?.delay ?? 1000;

    }

    /**
 /**
 * Enviar correo al usuario
 */
    static async sendUser(user) {

        CampaignLoggerService.smtp(
            this.campaign,
            "Preparando envío del correo.",
            {
                destinatarios: user.emails,
                cantidadCorreos: user.emails.length,
                tickets: user.tickets?.length ?? 0,
            }
        );


        CampaignLoggerService.smtp(
            this.campaign,
            "Conectando con Gmail..."
        );


        const result = await sendRaffleTicketsEmail({

            emails: user.emails,

            fullName: user.fullName,

            dni: user.dni,

            eventName: this.campaign.event.name,

            tickets: user.tickets

        });

        if (!result) {

            CampaignLoggerService.error(
                this.campaign,
                "Falló el envío del correo.",
                {
                    destinatarios: user.emails,
                    participante: user.fullName
                }
            );

            throw new Error(

                `No fue posible enviar el correo a ${user.fullName}`

            );

        }

        CampaignLoggerService.success(
            this.campaign,
            "Correo enviado correctamente.",
            {
                destinatarios: user.emails,
                totalTickets: user.tickets.length
            }
        );

        return true;

    }

}

module.exports = EmailQueueService;