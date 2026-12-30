# MP02.1 · Secreto JWT y elegibilidad histórica

- **Commit base:** `4057d04a20d23bc0ae8aa98d1f83f1af431acdc8` (MP02, publicado en `main`)
- **Fecha:** 2026-12-30
- **Reglas:** [BUSINESS_RULES.md](../subscriptions/BUSINESS_RULES.md)

## 1. Antes de desplegar

1. **`JWT_SECRET` en producción.** La aplicación ya no arranca si está vacío o es un valor de ejemplo. Comprobarlo antes del push. No cambiarlo si es válido: se conservan los tokens emitidos. Con menos de 32 caracteres arranca y avisa.
2. **Un push a `main` despliega.** El repositorio tiene despliegue automático de producción en Railway.
3. **RN16 está incumplida en producción** desde MP02: las compras que se validen con la suscripción ya vencida quedan sin bonus. Ver §6 para encontrarlas.

## 2. Problemas y correcciones

| Problema | Corrección |
|---|---|
| Secreto JWT por defecto en `middleware/auth.js`: permitía firmar tokens de administrador si faltaba la variable | `config/jwt.js` como única fuente, sin valor por defecto; validación al arrancar |
| MP02 negaba el bonus a compras legítimas validadas tras el vencimiento (RN16) | Se distingue elegibilidad actual e histórica |
| La ruta pública aceptaba `subscriptionBenefitMode` (`NONE`, `FORCE`) y un `id` arbitrario | El modo solo lo elige un administrador autenticado; `id` se descarta |
| Se podía dar bonus a eventos cerrados o LEGACY ya generados | Comprobación del evento antes de evaluar la suscripción |
| Un contador mayor que el historial permitía usos de más y se sobrescribía | Sin coincidencia no se concede ni se escribe |

Los demás campos internos (`status`, snapshot, vínculos de bonus) ya se sobrescribían en el servidor al crear y se descartaban al editar; ahora hay pruebas.

No cambian: duración, contenido ni algoritmo de los tokens; `assignAvailableTicketsToUser`; la asignación de números; `registerSubscriptionDuplicationUsage`; el formato del log; los modelos; las migraciones.

## 3. Evidencia de elegibilidad histórica

**Lo que existe.** Al registrar una compra, el servidor guarda `subscriptionSnapshot` (id, cliente, estado, `paymentValidated`, inicio, fin, `snapshotAt`), `subscriptionIdAtPurchase` y `subscriptionCheckedAt`. No hay fecha de validación del pago de la suscripción, historial de estados ni motivo de baja.

**Lo que se exige** (todo):

1. Snapshot con `paymentValidated=true` y estado `active` o `canceled_grace`.
2. Coincidencia de suscripción y cliente entre snapshot, compra y registro actual.
3. Momento de compra dentro de las fechas del snapshot y de las actuales, y a menos de 5 minutos de `subscriptionCheckedAt` y `createdAt`.
4. Suscripción actual todavía pagada y ya iniciada.
5. DNI de la compra igual al del titular.

**Si la suscripción ya no está vigente**, además debe haber vencido de forma natural: sin marca de desactivación, sin `canceledAt` anterior al fin y sin fin más temprano que el del snapshot.

Se usa siempre la suscripción original (`subscriptionIdAtPurchase`); una renovación no se consume. `hadActiveSubscriptionAtPurchase` sigue siendo una condición de entrada, pero ya no basta.

**Cambio respecto de MP02:** una compra sin snapshot ya no se decide por el estado actual; va a revisión.

## 4. Casos para revisión administrativa

La validación de la compra original procede siempre. La respuesta indica `subscriptionBenefit.reason` y `requiresReview`, y queda un aviso en el log del servidor. **No se guarda en la base de datos**.

| Motivo | Situación |
|---|---|
| `HISTORICAL_EVIDENCE_MISSING` | Sin snapshot o incompleto |
| `SNAPSHOT_INCONSISTENT` | Ids, cliente o fechas no cuadran |
| `SNAPSHOT_NOT_PAID`, `SNAPSHOT_STATUS_NOT_ELIGIBLE` | No estaba pagada o habilitada al comprar |
| `SUBSCRIPTION_NOT_PAID` | Hoy figura sin pago |
| `SUBSCRIPTION_ENDED_EARLY` | Revocada, reemplazada o acortada |
| `SUBSCRIPTION_OWNER_MISMATCH` | Otro DNI |
| `DUPLICATION_COUNTER_MISMATCH` | Contador e historial difieren |
| `PURCHASE_EVENT_CHANGED` | Se cambió el evento al validar |

Rechazos sin revisión: `SUBSCRIPTION_DEACTIVATED`, `SUBSCRIPTION_NOT_IN_PERIOD`, `EVENT_CLOSED`, `EVENT_ENDED`, `LEGACY_NUMBERS_ALREADY_GENERATED`, y los de saldo o duplicado.

**Límites del modelo**

- La edición de una suscripción en el panel envía siempre `recalcEnd`, lo que puede adelantar el fin unas horas. Tras vencer, esa suscripción saldrá como `SUBSCRIPTION_ENDED_EARLY`. Es conservador, pero puede ser frecuente.
- Una revocación hecha **después** del fin, sin usar desactivar, no se distingue del vencimiento natural. Y desactivar una ya marcada `canceled_expired` no deja marca.
- Si un administrador ejecuta `validate-payment` sobre una suscripción ya vencida, se le retira `paymentValidated` y sus compras pendientes pasan a revisión.
- El snapshot no está firmado: quien escriba en la base de datos puede alterarlo.

## 5. Archivos modificados

| Archivo | Cambio |
|---|---|
| `config/jwt.js` (nuevo), `.env.example` (nuevo) | Configuración JWT |
| `app.js`, `middleware/auth.js`, `routes/auth.routes.js`, `controllers/auth.controller.js`, `controllers/client.Controller.js` | Usan la fuente central; `optionalAuth` |
| `routes/user.routes.js` | `optionalAuth` en `POST /` |
| `utils/subscriptionEligibility.js` | Elegibilidad actual e histórica y de evento |
| `controllers/user.controller.js` | Modo e `id` en `create`; validación del beneficio; `requiresReview` |
| `test/` | Ampliado; secreto aleatorio por ejecución |

## 6. Localizar compras afectadas (solo lectura, no ejecutada)

Compras ya validadas sin bonus cuyo snapshot acredita pago. Es una preselección: hay que aplicar después las condiciones del §3.

```sql
SELECT u.id, u.dni, u."eventId", u."ticketsBought", u."createdAt", u."updatedAt",
       s.id AS sub_id, s.status, s."endAt", s."duplicationLimit", s."duplicationUsed"
FROM "Users" u
JOIN "Subscriptions" s ON s.id = u."subscriptionIdAtPurchase"
WHERE u.status AND NOT u."isSubscriptionBonus" AND NOT u."isFromSubscription"
  AND u."subscriptionBenefitMode" <> 'NONE'
  AND u."subscriptionSnapshot"->>'paymentValidated' = 'true'
  AND NOT EXISTS (SELECT 1 FROM "Users" b WHERE b."subscriptionBonusOfUserId" = u.id);
```

## 7. Pruebas

`npm test` (Node 24.19.0): **82 ejecutadas, 82 correctas, 0 fallidas, 0 omitidas.**

De las 38 de MP02 se adaptaron las de elegibilidad: los datos ahora llevan snapshot completo, y dos expectativas cambiaron por RN16 (vigencia terminada de forma natural y compra sin snapshot).

Las pruebas de compra y autorización, ejecutadas contra una copia de `4057d04`: 39 correctas y 30 fallidas.

| Tipo | Qué cubre |
|---|---|
| Integración HTTP con modelos simulados | Autorización, compra, validación, RN16, evento |
| Unitarias | Secreto JWT y middleware |
| Proceso real | `app.js` no arranca sin secreto o con uno inseguro |
| PostgreSQL | **No ejecutada** |

**No verificado:** consultas SQL reales, bloqueos y concurrencia, rollback, índice único, asignación real de números (simulada), frontend, y el arranque con configuración válida contra una base de datos.

## 8. Riesgos pendientes

- La generación LEGACY no bloquea la fila del evento: podría correr a la vez que una validación y dejar un bonus sin números.
- **RN15 (bloqueador para MP04):** `qrEnabled` es `true` por defecto y no significa «solo QR». Hoy solo se evitan números con `autoTicketAssignment=false`.
- `POST /api/users` aún acepta del cliente campos de OCR, QR y `paymentNotificationId`; no afectan al beneficio.
- P1-1 (límite sobrescrito) y P1-2 (borrado sin reversión) siguen abiertos.
- Los scripts de `scripts/` no pasan por estas reglas.
- El repositorio es público: conviene revisar qué archivos de datos están versionados.

## 9. Recomendación para MP03

1. Extraer el motor a un servicio con `evaluateBenefitEligibility` como única regla.
2. Guardar el resultado de la evaluación por compra, para que los casos de revisión no se pierdan (puede requerir migración).
3. Reprocesamiento administrativo con simulación, para RN16 ya incumplida (§6) y para las revisiones.
4. Registrar fecha de pago y motivo de baja de la suscripción.
5. Resolver P1-1 y P1-2, y probar con PostgreSQL aislado.
