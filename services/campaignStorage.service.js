const fs = require("fs");
const path = require("path");

const ACTIVE_FOLDER = path.join(__dirname, "..", "campaigns", "active");
const HISTORY_FOLDER = path.join(__dirname, "..", "campaigns", "history");

// Crear carpetas automáticamente si no existen
function ensureDirectories() {
    if (!fs.existsSync(ACTIVE_FOLDER)) {
        fs.mkdirSync(ACTIVE_FOLDER, { recursive: true });
    }

    if (!fs.existsSync(HISTORY_FOLDER)) {
        fs.mkdirSync(HISTORY_FOLDER, { recursive: true });
    }
}

// Generar ID único
function generateCampaignId(eventId) {
    const now = new Date();

    const yyyy = now.getFullYear();

    const MM = String(now.getMonth() + 1).padStart(2, "0");

    const dd = String(now.getDate()).padStart(2, "0");

    const hh = String(now.getHours()).padStart(2, "0");

    const mm = String(now.getMinutes()).padStart(2, "0");

    const ss = String(now.getSeconds()).padStart(2, "0");

    return `campaign_${yyyy}${MM}${dd}_${hh}${mm}${ss}_event${eventId}`;
}

// Crear campaña
function createCampaign(event) {
    ensureDirectories();

    const campaignId = generateCampaignId(event.id);

    const campaign = {
        campaignId,

        eventId: event.id,

        eventName: event.name,
        event: {

            id: event.id,

            name: event.name

        },

        status: "PENDING",

        createdAt: new Date(),

        startedAt: null,

        finishedAt: null,

        totalUsers: 0,

        processed: 0,

        sent: 0,

        failed: 0,

        pending: 0,

        currentIndex: 0,

        currentUser: {

            dni: null,

            name: null,

            emails: [],

            tickets: 0,

            startedAt: null,

            finishedAt: null,

            elapsed: 0

        },


        progress: {

            percent: 0,

            currentStep: "Esperando inicio",

            currentEmail: null,

            currentUserName: null,

            currentTicketCount: 0,

            remainingUsers: 0,

            estimatedRemaining: null,

            elapsed: "00:00:00"

        },


        paused: false,

        cancelled: false,

        statistics: {

            startedTimestamp: Date.now(),

            finishedTimestamp: null,

            elapsedMilliseconds: 0,

            elapsed: "00:00:00",

            averageTime: 0,

            fastest: null,

            slowest: null,

            emailsPerMinute: 0,

            estimatedRemaining: null,

            totalProcessingTime: 0,

            currentProcessingTime: 0

        },

        config: {
            delay: 4000,
            saveEvery: 10,
            maxRetries: 3,
        },

        errors: [],

        participants: [],

        logs: [],
    };

    const filePath = path.join(
        ACTIVE_FOLDER,
        `${campaignId}.json`
    );

    fs.writeFileSync(filePath, JSON.stringify(campaign, null, 2));

    return campaign;
}

// Obtener ruta
function getCampaignPath(campaignId) {
    return path.join(
        ACTIVE_FOLDER,
        `${campaignId}.json`
    );
}

// Cargar
function loadCampaign(campaignId) {
    const file = getCampaignPath(campaignId);

    if (!fs.existsSync(file)) {
        return null;
    }

    return JSON.parse(
        fs.readFileSync(file, "utf8")
    );
}

// Guardar
function saveCampaign(campaign) {
    const file = getCampaignPath(campaign.campaignId);

    fs.writeFileSync(file, JSON.stringify(campaign, null, 2));
}

// Mover al historial
function finishCampaign(campaign) {

    ensureDirectories();

    // Guardar la última versión del JSON
    saveCampaign(campaign);

    const origin = getCampaignPath(
        campaign.campaignId
    );

    if (!fs.existsSync(origin)) {

        return false;

    }

    const destination = path.join(

        HISTORY_FOLDER,

        `${campaign.campaignId}.json`

    );

    fs.renameSync(

        origin,

        destination

    );

    return true;

}

// Listar historial
function listHistory() {
    ensureDirectories();

    return fs
        .readdirSync(HISTORY_FOLDER)
        .filter((x) => x.endsWith(".json"));
}

// Leer historial
function loadHistory(campaignId) {
    const file = path.join(
        HISTORY_FOLDER,
        `${campaignId}.json`
    );

    if (!fs.existsSync(file)) {
        return null;
    }

    return JSON.parse(
        fs.readFileSync(file, "utf8")
    );
}

// Eliminar
function deleteCampaign(campaignId) {
    const file = path.join(
        HISTORY_FOLDER,
        `${campaignId}.json`
    );

    if (fs.existsSync(file)) {
        fs.unlinkSync(file);
    }
}


module.exports = {
    createCampaign,
    loadCampaign,
    saveCampaign,
    finishCampaign,
    listHistory,
    loadHistory,
    deleteCampaign,

};