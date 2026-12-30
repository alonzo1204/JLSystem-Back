// Registro de los casos que debe revisar un administrador.
const sequelize = require("../db/connection");
const SubscriptionBenefitReview = require("../models/subscriptionBenefitReview");
const { ACTIONS, recordAudit } = require("./benefitAudit.service");
const { isBenefitSchemaReady } = require("./benefitSchema.service");

// El bonus se concedió, pero no hay un correo verificado al que avisar
const UNVERIFIED_RECIPIENT = "NOTIFICATION_RECIPIENT_UNVERIFIED";

// Un caso por compra y motivo; repetirlo suma ocurrencias. Si estaba resuelto,
// vuelve a abrirse. Uno descartado sigue cerrado, pero el panel lo señala.
async function saveReview(review, transaction) {
  if (!(await isBenefitSchemaReady(transaction))) return;

  const previous = await SubscriptionBenefitReview.findOne({
    where: { purchaseId: review.purchaseId, reason: review.reason },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  await sequelize.query(
    `INSERT INTO "SubscriptionBenefitReviews"
       ("purchaseId", "reason", "source", "subscriptionId", "eventId",
        "status", "occurrences", "createdAt", "updatedAt")
     VALUES (:purchaseId, :reason, :source, :subscriptionId, :eventId,
             'OPEN', 1, :now, :now)
     ON CONFLICT ("purchaseId", "reason") DO UPDATE
       SET "source" = EXCLUDED."source",
           "status" = CASE "SubscriptionBenefitReviews"."status"
                        WHEN 'RESOLVED' THEN 'OPEN'
                        ELSE "SubscriptionBenefitReviews"."status" END,
           "subscriptionId" = EXCLUDED."subscriptionId",
           "eventId" = EXCLUDED."eventId",
           "occurrences" = "SubscriptionBenefitReviews"."occurrences" + 1,
           "updatedAt" = EXCLUDED."updatedAt"`,
    { replacements: { ...review, now: new Date() }, transaction }
  );

  if (previous?.status === "RESOLVED") {
    await recordAudit(
      {
        action: ACTIONS.REVIEW_REOPENED,
        adminId: null,
        eventId: review.eventId,
        targetType: "REVIEW",
        targetId: previous.id,
        reason: "Se volvió a detectar la misma inconsistencia",
        details: { purchaseId: review.purchaseId, reason: review.reason },
      },
      transaction
    );
  }
}

module.exports = { UNVERIFIED_RECIPIENT, saveReview };
