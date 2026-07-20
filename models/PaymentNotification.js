const { DataTypes } = require("sequelize");
const sequelize = require("../db/notificationConnection");

const PaymentNotification = sequelize.define(
    "PaymentNotification",
    {

        // ====================================================
        // ID INTERNO
        // ====================================================

        id: {
            type: DataTypes.BIGINT,
            autoIncrement: true,
            primaryKey: true
        },

        // ====================================================
        // EVENTO RECIBIDO
        // ====================================================

        event_id: {
            type: DataTypes.STRING(120),
            allowNull: false,
            unique: true
        },

        event_type: {
            type: DataTypes.STRING(80),
            allowNull: false
        },

        captured_at: {
            type: DataTypes.DATE,
            allowNull: false
        },

        received_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW
        },

        // ====================================================
        // BUSINESS
        // ====================================================

        business_id: {
            type: DataTypes.STRING(100)
        },

        business_name: {
            type: DataTypes.STRING(255)
        },

        // ====================================================
        // CAPTURER
        // ====================================================

        capturer_id: {
            type: DataTypes.STRING(100)
        },

        capturer_name: {
            type: DataTypes.STRING(255)
        },

        // ====================================================
        // PAYMENT
        // ====================================================

        entity: {
            type: DataTypes.STRING(100)
        },

        medium: {
            type: DataTypes.STRING(100)
        },

        profile: {
            type: DataTypes.STRING(100)
        },

        amount: {
            type: DataTypes.DECIMAL(12, 2),
            allowNull: false
        },

        currency: {
            type: DataTypes.STRING(10)
        },

        payer_name: {
            type: DataTypes.STRING(255)
        },

        operation_code: {
            type: DataTypes.STRING(100)
        },

        // ====================================================
        // ORIGEN
        // ====================================================

        origin: {
            type: DataTypes.STRING(30)
        },

        status: {
            type: DataTypes.STRING(30)
        },

        // ====================================================
        // ESTADO INTERNO JL SYSTEM
        // ====================================================

        validation_status: {
            type: DataTypes.ENUM(
                "PENDING",
                "MATCHED",
                "APPROVED",
                "REJECTED",
                "DUPLICATED",
                "MANUAL_REVIEW"
            ),
            allowNull: false,
            defaultValue: "PENDING"
        },

        // Ya fue utilizada por JLSystem
        is_consumed: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: false
        },

        consumed_at: {
            type: DataTypes.DATE,
            allowNull: true
        },

        // Campo reservado para futuras funcionalidades
        reserved_flag: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: false
        },

        // Campo libre para futuras referencias
        reference: {
            type: DataTypes.STRING(255),
            allowNull: true
        },

        // Relación con JLSystem (opcional)
        jl_user_id: {
            type: DataTypes.INTEGER,
            allowNull: true
        },

        jl_event_id: {
            type: DataTypes.INTEGER,
            allowNull: true
        },

        // JSON ORIGINAL RECIBIDO
        payload: {
            type: DataTypes.JSONB,
            allowNull: false
        }

    },

    {

        tableName: "PaymentNotifications",

        timestamps: true,

        indexes: [

            {
                unique: true,
                fields: ["event_id"]
            },

            {
                fields: ["operation_code"]
            },

            {
                fields: ["validation_status"]
            },

            {
                fields: ["is_consumed"]
            },

            {
                fields: ["captured_at"]
            },

            {
                fields: ["entity"]
            },

            {
                fields: ["medium"]
            },

            {
                fields: ["status"]
            }

        ]

    }

);

module.exports = PaymentNotification;