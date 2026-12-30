# JL System · Auditoría de duplicación por suscripción (MP01 V2)

- **Commit auditado:** `61ffa18b8107e0f848da52b22ad426cc96ec0c03` (rama `main`; solo `ANALISIS-JL.md` y `RUTAS-JL.md` sin seguimiento)
- **Fecha:** 2026-12-30
- **Método:** inspección estática. No se ejecutaron servidor, pruebas, scripts, migraciones ni SQL, y no se accedió a ninguna base de datos. Toda afirmación sobre datos reales es una hipótesis hasta correr las consultas del §11.
- **Líneas:** son las del commit auditado.

## 1. Resumen ejecutivo

**Causa raíz confirmada.** Una compra hecha antes de suscribirse nunca se duplica por dos motivos que se suman:

1. El bonus solo se crea al validar la compra (`status` de `false` a `true`), y exige `hadActiveSubscriptionAtPurchase === true`. Ese dato se fija una sola vez, al registrar la compra (`controllers/user.controller.js` 667-798 y 2501-2518).
2. Al activar la suscripción no se busca ninguna compra. Solo se llama a la auto-inscripción (`controllers/subscription.controller.js` 4270-4315 y 3219-3254).

Por eso fallan tanto las compras ya validadas como las que estaban pendientes y se validan después.

**Sobre la observación del propietario** («los códigos se generan al validar el pago»): es correcta solo en parte.

| «Código» | Cuándo nace | Cuándo se vincula a la compra |
|---|---|---|
| `Users.code` (6 caracteres) | Al **registrar** la compra (`user.controller.js` 625-660) | En el mismo momento |
| `RaffleNumbers.number`, `INCREMENTAL_POOL` | **Antes**, en bloques, al crear el evento o al expandir | Al **validar** (`status` false→true) |
| `RaffleNumbers.number`, `LEGACY` | Cuando el admin ejecuta la generación en lote | En ese lote |
| `EntryPasses.code` (QR) | Cuando el admin llama a `POST /api/entry-passes/generate` | En esa llamada |

**Otros riesgos graves** encontrados al seguir el flujo:

- Un cliente autenticado puede activar cualquier suscripción sin pagar (P0-1).
- Suscripciones pendientes o desactivadas dan bonus (P0-2).
- El límite de duplicaciones ajustado a mano se sobrescribe (P1-1).

**Recomendación:** extraer la creación del bonus a un servicio (alternativa B), que cree una compra bonus sin tocar la original (C), e invocarlo desde la validación, desde la activación y desde un endpoint administrativo de reprocesamiento. No requiere migraciones.

## 2. Mapa del backend

Node.js, Express 4, Sequelize 6 y PostgreSQL. Dos conexiones: principal (`db/connection.js`) y notificaciones (`db/notificationConnection.js`). `app.js` monta las rutas y ejecuta `sequelize.sync()` sin `alter`.

| Área | Componentes | Responsabilidad |
|---|---|---|
| Modelos | `user` (compras), `subscription`, `plan`, `client`, `event`, `RaffleNumber`, `entryPass`, `PaymentNotification`, `admin`, `emailVerification`, `product`, `vehicle` | Persistencia |
| Relaciones | `User`→`Event`; `User`↔`Client` por `dni` sin FK; `Subscription`→`Client`, `Plan`; `RaffleNumber`→`User`, `Event`; `EntryPass`→`Event`. `subscriptionBonusOfUserId`, `subscriptionIdAtPurchase` y `EntryPass.purchaseId` son referencias lógicas sin asociación Sequelize | |
| Compras | `controllers/user.controller.js` | Alta, validación, bonus, borrado |
| Tickets | `controllers/raffleNumber.controller.js` | Pool, asignación, generación LEGACY, consultas |
| Suscripciones | `controllers/subscription.controller.js`, `utils/subscriptions.js`, `utils/subscriptionStates.js`, `utils/subscriptionDate.js` | Ciclo de vida |
| Auto-inscripción | `services/autoEnroll.service.js` | Crea participaciones incluidas en la membresía |
| Eventos | `controllers/event.controller.js` | CRUD, primer bloque, auto-inscripción |
| QR | `controllers/entrypass.controller.js`; trigger `ensure_event_qr_enabled` | Pases de ingreso |
| Pagos (webhook) | `paymentNotification.*`, `services/telegram.service.js` | Registra avisos PayCap. **No valida compras** |
| OCR | `workers/OcrWorker.js`, `services/OcrService.js` | No se inicia; `findNotification` y `updateUser` no están implementados |
| Notificaciones | `utils/emailHelper.js`, `services/emailQueue.service.js`, `campaign.controller.js` | Correos |
| Seguridad | `middleware/auth.js` | JWT y API key |
| Jobs | **No hay cron ni procesos programados.** Solo `setImmediate` (event 346, 505; subscription 3235, 4296) | |
| Hooks | Solo `EntryPass.beforeCreate`. **Ningún hook en `User` ni `Subscription`** | |
| Auditoría | `duplicationLog`, `autoNote`, `notes`. No hay tabla de auditoría ni registro de quién validó | |
| Migraciones relevantes | `20260722193224` (pool e índices únicos), `20260725214256` (snapshot y bonus), `20260801051051` (duplicación y CHECK 0-12), `20260903162150` (modo de beneficio). `20260801055524` está vacía | |
| Scripts | `backfillValidatedRaffleUsers.js`, `duplicateEvent39SubscriptionBonus.js`, `generateMissingRaffleNumbers.js`, `export-active-subscriptions.js` | Operación manual |
| Pruebas | **No existen** (`package.json` sin suite) | |

```mermaid
graph LR
  UR[routes/user] --> UC[user.controller]
  SR[routes/subscription] --> SC[subscription.controller]
  ER[routes/event] --> EC[event.controller]
  UC -->|require diferido| RC[raffleNumber.controller]
  UC --> U[(Users)]
  UC --> S[(Subscriptions)]
  UC --> M[emailHelper]
  SC --> S
  SC --> SU[utils/subscription*]
  SC -->|setImmediate| AE[autoEnroll.service]
  EC -->|setImmediate| AE
  EC --> RC
  AE --> U
  RC --> RN[(RaffleNumbers)]
  RC --> E[(Events)]
  SCR[scripts/duplicateEvent39] --> RC
  SCR --> U
  SCR --> S
```

## 3. Inventario de escrituras de `status`

El `status` de una transacción es `Users.status`, un booleano (`models/user.js`): `false` = pendiente, `true` = validada. No existe estado «rechazada» ni «cancelada»; se rechaza borrando la fila. `validationStatus` y `ocrStatus` son campos distintos y no disparan nada.

### 3.1 `Users.status`

| # | Ubicación / función | Origen | Antes → después | Condiciones | Tx SQL | Efectos |
|---|---|---|---|---|---|---|
| U1 | `user.controller.js` 720, `create` | `POST /api/users` (público) | — → `false` | Evento activo y cupo | No | Genera `code`, snapshot de suscripción, `ticketsBought` |
| U2 | `user.controller.js` 2268, `update` | `PUT /api/users/:id` (admin) | `false` → `true` | `wasValidated=false` | Sí, con bloqueos | Tickets, bonus, contadores, correo |
| U2b | misma | misma | `true` → `false` | Siempre rechazado con 409 (2205-2218), tenga o no tickets | Rollback | Ninguno |
| U2c | misma | misma | `true` → `true` | Actualiza otros campos | Sí | Sin tickets, bonus ni correo |
| U3 | `user.controller.js` 2575, bonus en `update` | interno | — → `true` | Ver §7 | La de U2 | Fila bonus, `validationStatus=VALIDATED` |
| U4 | `autoEnroll.service.js` 268, `autoEnrollSubscribersForEvent` | crear o editar evento | — → `true` | Evento `subs_only`/`subs_and_public` | No, `bulkCreate` | **No asigna números ni genera bonus** |
| U5 | `autoEnroll.service.js` 604, `autoEnrollSubscriberIntoEligibleEvents` | activar suscripción | — → `true` | Suscripción validada y vigente | No, `bulkCreate` | Igual que U4 |
| U6 | `duplicateEvent39SubscriptionBonus.js` 1285, `createBonusForSourceUser` | script manual | — → `true` | Compra con `paymentImage`; **no mira `status` del origen** | Sí | Bonus, números, log |

Otras escrituras de `Users` que no tocan `status`: `OcrWorker.js` 36-59 (campos OCR; worker inactivo) y `user.controller.js` 3421-3436 (`destroy`). No hay SQL directo ni actualizaciones masivas de `Users.status` fuera de U4 y U5. `backfillValidatedRaffleUsers.js` lee `status` y solo asigna números. Un cambio hecho directamente en la base de datos no dispara nada.

### 3.2 `Subscriptions.status`

Valores: `pending_validation`, `active`, `past_due`, `canceled_grace`, `canceled_expired`. Ninguno de estos puntos genera tickets o bonus ni toca el consumo. Salvo `validatePayment` y `update`, tampoco envían a auto-inscripción.

| Ubicación en `subscription.controller.js` | Endpoint | Transición | Tx |
|---|---|---|---|
| 754 `create` | `POST /` | → `pending_validation` | Sí |
| 1842 `renew` | `POST /:id/renew` | → `pending_validation` (fila nueva) | Sí |
| 331, 1018, 1105, 2021, 2206 | crear y listados GET | vencidas → `canceled_expired` | Solo 331 |
| 2385 | listado de pendientes | pendiente vencida → `canceled_expired` | No |
| 1324-1337 `cancel` | `POST /:id/cancel` | → `canceled_grace` / `canceled_expired` | No |
| 2953-3185 `update` | `PUT /:id` | **cualquier → cualquiera** | No |
| 3366-3376 `destroy` | `DELETE /:id` | → `canceled_expired` (no cambia `endAt`) | No |
| 3760-3782 `validatePayment` | `POST /:id/validate-payment` | vencida → `canceled_expired` | Sí |
| 3973-3991, 4060-4078 | misma | anteriores → `canceled_expired` | Sí |
| 4118-4143 | misma | `pending_validation` → `active` | Sí |
| `utils/subscriptions.js` 37 `cancelOverlappingActives` | desde `update` | otras vigentes → `canceled_expired` | No en esta llamada |

### 3.3 Otros `status`

`RaffleNumbers.status` (asignación 1263, liberación en `user.controller.js` 3346, `bulkCreate` 727), `EntryPasses.status` (canje) y `Events.status` / `raffleStatus` (crear y editar evento; `raffleStatus` se puede cambiar con `req.body` y ningún código lo pone en `FINALIZED`).

### 3.4 Mecanismo que genera tickets

Es la opción **D** con condición **A**: llamada explícita desde el controlador, solo en el cambio efectivo.

```js
// user.controller.js 2125-2220
const wasValidated = user.status === true;
const isValidationTransition = !wasValidated && wantsValidation;
```

No es un hook (C), no es un job (E) y no basta con recibir `status: true` (B).

## 4. Trazabilidad: validación → códigos

```mermaid
flowchart TD
  A[PUT /api/users/:id status=true] --> B[Bloquear User FOR UPDATE]
  B --> C{era true y piden false?}
  C -->|si| X[409]
  C -->|no| D[Bloquear Event FOR UPDATE]
  D --> E[user.update]
  E --> F{false a true?}
  F -->|no| Z[commit sin efectos]
  F -->|si| G{POOL y auto asignacion?}
  G -->|si| H[assignAvailableTicketsToUser]
  G -->|no| I
  H --> I{califica para bonus?}
  I -->|si| J[validar beneficio, crear bonus, asignar, registrar uso]
  I -->|no| K[commit]
  J --> K
  K --> L{POOL y hay numeros?}
  L -->|si| M[correo fuera de la transaccion]
```

```mermaid
flowchart TD
  EC[event.create] --> GB[generateRaffleBlockForEvent]
  GB --> BN[buildRaffleNumber]
  BN --> AV[(RaffleNumbers AVAILABLE)]
  AS[assignAvailableTicketsToUser] --> Q{hay suficientes?}
  Q -->|no| GB
  Q -->|si| SEL[seleccion aleatoria FOR UPDATE SKIP LOCKED]
  AV --> SEL
  SEL --> OK[(ASSIGNED userId, assignmentId)]
  LG[POST generate-raffle-numbers] --> LEG[(RaffleNumbers LEGACY)]
```

### 4.1 Funciones responsables

| Función | Archivo y líneas | Qué hace |
|---|---|---|
| `generateCode` | `user.controller.js` 862 | `Users.code` |
| `buildRaffleNumber` / `getLetterPrefix` | `raffleNumber.controller.js` 172 / 134 | Formato del número |
| `generateRaffleBlockForEvent` | `raffleNumber.controller.js` 256-864 | Pre-genera números (primer bloque 3952, máximo 9984) |
| `assignAvailableTicketsToUser` | `raffleNumber.controller.js` 891-1373 | **Asigna** números a una compra o bonus |
| `generateRaffleNumbers` | `raffleNumber.controller.js` 2283-2782 | Lote LEGACY |
| `makeCode` / `generate` | `entrypass.controller.js` 43 / 71-203 | Código de pase |
| `qrSvgLabeled` | `entrypass.controller.js` 295 | Dibuja el QR |
| Bloque en `update` | `user.controller.js` 2520-2766 | **Crea la compra bonus** (inline, no es función) |

### 4.2 Unicidad, disponibilidad y atomicidad

| Protección | Evidencia | Observación |
|---|---|---|
| `(eventId, number)` y `(eventId, sequence)` únicos | migración `20260722193224` | Impiden números repetidos por evento |
| Un bonus por compra: `ux_users_subscriptionBonusOfUserId` | migración `20260725214256` | Garantía principal de idempotencia |
| `EntryPasses.code` único | `models/entryPass.js` | |
| `(eventId, subIdSnapshot)` único | solo en `models/user.js` | **Ninguna migración lo crea**; `sync()` no lo añade a tablas existentes |
| `Users.code` | `unique: false` | Se comparte por DNI a propósito |
| Bloqueos | User → Event → Subscription; números `SKIP LOCKED` | La fila del evento serializa sus asignaciones |

La validación, la asignación, el bonus y el registro de consumo comparten **una sola transacción** (2052 → 2816); cualquier error revierte todo, incluida la expansión del pool. El correo va después del commit y no tiene reintento persistente.

### 4.3 LEGACY frente a INCREMENTAL_POOL

| | LEGACY | INCREMENTAL_POOL |
|---|---|---|
| Números al validar | No | Sí, si `autoTicketAssignment` |
| Bonus y consumo al validar | Sí | Sí |
| Números del bonus | En el lote, con `ticketsBought × numbersPerTicket` | Inmediatos, 1 por `ticketsBought` |
| Bonus creado después del lote | **Queda sin números** (`ticketsGenerated=true` bloquea repetir) | No aplica |

### 4.4 Respuestas a las diez preguntas

1. **¿Misma función para originales y bonus?** Sí para asignar (`assignTicketsIfNecessary` → `assignAvailableTicketsToUser`).
2. **¿El generador puede invocarse sin cambiar `status`?** Sí. Está exportado y los scripts ya lo usan.
3. **¿Hay una función reutilizable solo para bonus?** No en la API. La creación está inline en `exports.update` y las funciones de validar y registrar no se exportan. El script del evento 39 tiene una versión propia atada a `EVENT_ID = 39`.
4. **¿El bonus tiene transacción propia?** Tiene fila propia en `Users`; comparte la transacción SQL con la original.
5. **¿Necesita validar pago?** No. Nace con `status=true`.
6. **¿Volver a guardar una validada?** Sin efectos sobre tickets ni bonus. Sí puede alterar datos como `ticketsBought`, que no se protege.
7. **¿Cambiar `status` artificialmente?** La API impide `true`→`false`. Si se hiciera por SQL y se revalidara: no se repiten números (`ALREADY_ASSIGNED`) ni bonus (búsqueda e índice único), pero se reenviaría el correo. Y **seguiría sin bonus** si el snapshot era `false`.
8. **¿Efectos de reprocesar la original?** Los de la pregunta 7. Además, si hay bonus sin registro en el log, se registraría su consumo (2561-2747).
9. **¿Cómo se evitan números en eventos solo QR?** **No hay un mecanismo propio.** `qrEnabled` no se consulta al generar ni al asignar. Solo se evita con `raffleMode=LEGACY` sin ejecutar el lote, o con `autoTicketAssignment=false`. Un evento nuevo es POOL por defecto y genera su primer bloque (`event.controller.js` 58-64, 287-309).
10. **¿Cómo quedan intactos los originales?** La asignación solo toma filas `AVAILABLE` sin usuario y omite compras que ya tienen números. El borrado (`remove`) sí los libera.

## 5. Motor de suscripciones

| Elemento | Real |
|---|---|
| Campos en `Subscriptions` | `duplicationLimit`, `duplicationUsed`, `duplicationLog`, `lastDuplicationAt`. `duplicationRemaining` **no existe**: se calcula |
| Campos en `Users` | `isSubscriptionBonus`, `subscriptionBonusOfUserId`, `subscriptionIdAtPurchase`, `hadActiveSubscriptionAtPurchase`, `subscriptionSnapshot`, `subscriptionBenefitMode`. `subscriptionBonusOfUserId` es el **id de la compra origen**, no de un usuario persona |
| `subscriptionId`, `eventId` | En `Users`: `subscriptionIdAtPurchase`, `eventId`; en el log: `eventId` |
| `validateSubscriptionDuplicationBenefit` | `user.controller.js` 1055-1394. Único invocador: línea 2539 |
| `registerSubscriptionDuplicationUsage` | `user.controller.js` 1396-2027. Único invocador: línea 2735 |
| Equivalente en script | `registerEvent39Usage` (1516-1761) |
| Límite por plan | `getDuplicationLimitByPlan`, duplicada en `user.controller.js` 1030 y `subscription.controller.js` 34: mes 1, trimestre 3, semestre 6, año 12. Ignora `intervalCount` |

**Selección de suscripción** (`getSubscriptionSnapshotByDni`, `user.controller.js` 21-257): cliente por DNI exacto; suscripción con `startAt <= ahora < endAt`, la de inicio más reciente. **No filtra `status` ni `paymentValidated`**, y la validación tampoco los comprueba.

**Orden de evaluación:** primero si el evento ya se consumió (1184-1317) y después el saldo (1335). Es correcto respecto de las reglas 7 y 8.

**Modos:** `NONE` excluye el bonus. `AUTO` y `FORCE` se comportan igual al validar; `FORCE` solo añade un 409 al registrar si no hay snapshot (692-705). El endpoint público acepta el modo desde el cuerpo.

```mermaid
flowchart TD
  A[Validacion false a true] --> B{modo NONE, sin snapshot, bonus o auto inscripcion?}
  B -->|si| N[sin bonus]
  B -->|no| C[bloquear Subscription]
  C --> D{evento ya en el log APPLIED?}
  D -->|si, compra ya listada| N
  D -->|si, compra nueva| F[no consume uso]
  D -->|no| E{usos en log menor que limite?}
  E -->|no| N
  E -->|si| G[consume un uso]
  F --> H[crear o reutilizar bonus]
  G --> H
  H --> I[asignar numeros]
  I --> J[actualizar log, used, limit, lastDuplicationAt]
```

**¿Hay bonus sin consumo registrado?** En el camino actual de la API no, porque es una sola transacción. Pueden existir por versiones anteriores o intervención manual (hipótesis). El caso inverso, **consumo sin bonus, sí se produce hoy** al borrar una compra (P1-2).

## 6. Activación de suscripciones

| Forma | ¿Existe? | Función |
|---|---|---|
| Validación manual | Sí | `validatePayment` (3471-4410) → `activateFromValidation` (`subscriptionStates.js` 127) |
| Edición administrativa **o de cliente** | Sí | `update` (2476-3331) con `status:"active"` |
| Automática o webhook | No | PayCap no toca suscripciones |
| Renovación | Crea una fila `pending_validation`; se activa por las dos primeras | `renew` |
| Reactivación | Solo con `update` | |
| Inicio de una renovación programada | No hay evento: ya está `active` con `startAt` futuro | |

```mermaid
flowchart TD
  A[POST validate-payment] --> B[bloquear Client y Subscription]
  B --> C[duplicationLimit = limite del plan]
  C --> D{ya activa y validada?}
  D -->|si| E[guardar y responder 200]
  D -->|no| F[resolver solapes]
  F --> G[activar y commit]
  G --> H{vigente ahora?}
  H -->|si| I[setImmediate autoEnroll]
  H -->|no| J[fin]
  I --> K[crea participaciones incluidas]
  K --> L[NO busca compras previas]
```

| ¿Al activar…? | Hoy |
|---|---|
| busca compras validadas | No |
| identifica el evento actual | No (la auto-inscripción recorre **todos** los eventos de membresía) |
| evalúa compras sin bonus | No |
| invoca el motor de duplicación | No |
| actualiza contador e historial | No |
| protege contra repetición | `validatePayment`: parcial (sale antes, pero tras reescribir el límite). `update`: repite auto-inscripción |

## 7. Condiciones exactas del bonus

`user.controller.js` 2501-2518: `ENABLE_SUBSCRIPTION_BONUS`, transición de validación, modo ≠ `NONE`, `hadActiveSubscriptionAtPurchase`, `subscriptionIdAtPurchase` no nulo, no es bonus, no es de auto-inscripción y `ticketsBought > 0`. No comprueba evento abierto, `endDate` ni estado de la suscripción.

## 8. Causas raíz confirmadas

| ID | Síntoma del contexto | Causa | Evidencia |
|---|---|---|---|
| CR1 | Compra previa sin duplicación | Elegibilidad congelada al registrar y ausencia de retroactividad al activar | `user.controller.js` 667-798, 2501-2518; `subscription.controller.js` 4270-4315 |
| CR2 | Contadores inconsistentes con el historial | El borrado no revierte el consumo; el consumo se recalcula solo desde el log | `user.controller.js` 3174-3516, 1166-1177 |
| CR3 | Incrementos administrativos perdidos | `validatePayment` y `update` imponen el límite del plan | `subscription.controller.js` 3677, 2850-2857 |

## 9. Hipótesis pendientes

| ID | Hipótesis | Cómo confirmarla |
|---|---|---|
| H1 | Las duplicaciones manuales sin consumo se hicieron creando otra compra o por SQL, no existe endpoint para ello | Q9 y entrevista al operador |
| H2 | Hay bonus sin log anteriores a `20260801051051` | Q2 |
| H3 | Falta el índice `ux_users_eventId_subIdSnapshot` en producción, con auto-inscripciones repetidas | Q10, Q11 |
| H4 | La migración del índice de bonus está aplicada en producción | Q10 |
| H5 | El script del evento 39 creó bonus para compras no validadas | Q8 |

## 10. Hallazgos

### P0

**P0-1 · Activación de suscripciones sin autorización.** `routes/subscription.routes.js` expone `PUT /:id` con `verifyClientOrAdmin`, y `update` (2476-3331) no consulta `req.user`. Un cliente puede enviar `status:"active"` (pone `paymentValidated=true`, línea 3005), cambiar plan o fechas, propio o ajeno. Ninguna ruta de `subscription.controller.js` comprueba propiedad (`create`, `cancel`, `renew`, `destroy`, listados).

**P0-2 · Bonus con suscripción no pagada o desactivada.** `getSubscriptionSnapshotByDni` (56-105) y `validateSubscriptionDuplicationBenefit` (1087-1117) no filtran `status` ni `paymentValidated`. Basta crear una solicitud antes de comprar. `destroy` no cambia `endAt`, así que la desactivada sigue contando.

**P0-3 · Sin duplicación retroactiva** (CR1). Incumple las reglas 1, 2 y 3.

### P1

- **P1-1 · Límite sobrescrito** (CR3). Incluso revalidar una suscripción ya activa lo reescribe (3677 antes de 3823-3840). El tope `CHECK` 0-12 impide además incrementos mayores. Incumple la regla 6.
- **P1-2 · Borrar una compra no revierte el consumo.** `remove` elimina bonus y libera números sin tocar `duplicationLog`. El estado `REVERTED` está definido (2029) y nunca se escribe.
- **P1-3 · Eventos finalizados reciben tickets y bonus.** `update` no mira `Events.status` ni `endDate`; solo la asignación POOL rechaza `FINALIZED`/`DRAWN` (1036-1045), que ningún código establece. La auto-inscripción tampoco filtra eventos cerrados. Incumple la regla 4.
- **P1-4 · Contador sin historial ignorado** (1166-1177, 1781-1803). Si `duplicationUsed` supera los usos del log, el motor concede usos de más y luego baja el contador. Relacionado con la regla 5.
- **P1-5 · Auto-inscripciones sin números en POOL.** U4 y U5 nacen validadas y sin asignación; revalidarlas no hace nada. Solo lo corrige el backfill.
- **P1-6 · El script del evento 39 no exige compra validada** (`duplicateEvent39SubscriptionBonus.js` 2013-2025, 2172, 1187). Filtra por `paymentImage`, no por `status`, y `FORCE_DRY_RUN=false`. No debe reutilizarse como base.
- **P1-7 · Seguridad fuera del alcance principal:** secreto JWT con valor por defecto (`middleware/auth.js` 2) y `routes/campaign.routes.js` sin autenticación.

### P2

- **P2-1** LEGACY: un bonus creado tras el lote queda sin números (§4.3).
- **P2-2** Cada `PUT /api/events/:id` relanza la auto-inscripción (`event.controller.js` 504-505); depende del índice de H3 para no duplicar.
- **P2-3** La misma línea 505 no captura el rechazo de la promesa; un fallo puede terminar el proceso de Node.
- **P2-4** `update` de compras permite cambiar `ticketsBought`, `dni` o `eventId` ya validados, dejando números y bonus incoherentes.
- **P2-5** `create` de compras comprueba el cupo y suma abonos sin transacción (461-618).
- **P2-6** El cruce compra-cliente usa DNI exacto; el script usa `TRIM`.
- **P2-7** El consumo es por suscripción: dos suscripciones que cubren el mismo evento (cambio de plan) pueden consumir un uso cada una.

### P3

- `getDuplicationLimitByPlan` triplicada (con el script); `intervalCount` no escala el límite.
- `FORCE` no difiere de `AUTO` al validar.
- Sin pruebas, sin registro de quién validó, correo sin reintento, migración `20260801055524` vacía.

## 11. Auditoría histórica: consultas SELECT (no ejecutadas)

Correr sobre una copia o con un usuario de solo lectura. `log` se reutiliza en Q2-Q4:

```sql
-- CTE base
WITH log AS (
  SELECT s.id AS sub_id, (x->>'eventId')::int AS event_id, x
  FROM "Subscriptions" s
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(s."duplicationLog") = 'array'
         THEN s."duplicationLog" ELSE '[]'::jsonb END) x
  WHERE x->>'status' = 'APPLIED'
),
pairs AS (
  SELECT sub_id, event_id, o::int AS original_id
  FROM log CROSS JOIN LATERAL
    jsonb_array_elements_text(COALESCE(x->'originalUserIds','[]'::jsonb)) o
  UNION
  SELECT sub_id, event_id, (x->>'originalUserId')::int
  FROM log WHERE x->>'originalUserId' IS NOT NULL
)
SELECT * FROM pairs;
```

```sql
-- Q1. Compras elegibles de eventos abiertos sin bonus
SELECT u.id, u.dni, u."eventId", u."ticketsBought", u."createdAt",
       s.id AS subscription_id, u."hadActiveSubscriptionAtPurchase"
FROM "Users" u
JOIN "Events" e ON e.id = u."eventId"
JOIN "Clients" c ON TRIM(c.dni) = TRIM(u.dni)
JOIN "Subscriptions" s ON s."clientId" = c.id
 AND s."paymentValidated" AND s.status IN ('active','canceled_grace')
 AND s."startAt" <= now() AND s."endAt" > now()
WHERE u.status AND NOT u."isSubscriptionBonus" AND NOT u."isFromSubscription"
  AND u."subscriptionBenefitMode" <> 'NONE' AND u."ticketsBought" > 0
  AND e.status AND e."raffleStatus" NOT IN ('FINALIZED','DRAWN')
  AND e."endDate" >= CURRENT_DATE
  AND NOT EXISTS (SELECT 1 FROM "Users" b WHERE b."subscriptionBonusOfUserId" = u.id);
-- Para auditar eventos cerrados: cambiar el filtro de evento por su negación y
-- el de vigencia por s."startAt"::date <= e."endDate" AND s."endAt"::date >= e."startDate".

-- Q2. Bonus sin historial (anteponer la CTE log/pairs)
SELECT b.id AS bonus_id, b."subscriptionBonusOfUserId" AS original_id,
       b."eventId", b."subscriptionIdAtPurchase"
FROM "Users" b
WHERE b."isSubscriptionBonus"
  AND NOT EXISTS (SELECT 1 FROM pairs p
                  WHERE p.original_id = b."subscriptionBonusOfUserId"
                    AND p.event_id = b."eventId");

-- Q3. Historial sin bonus o sin compra (anteponer la CTE)
SELECT p.sub_id, p.event_id, p.original_id,
       u.id IS NULL AS original_borrada, b.id IS NULL AS sin_bonus
FROM pairs p
LEFT JOIN "Users" u ON u.id = p.original_id
LEFT JOIN "Users" b ON b."subscriptionBonusOfUserId" = p.original_id
WHERE u.id IS NULL OR b.id IS NULL;

-- Q4. Contadores frente al historial (anteponer la CTE)
SELECT s.id, s."duplicationUsed", COUNT(l.sub_id) AS usos_log,
       COUNT(DISTINCT l.event_id) AS eventos_distintos,
       s."lastDuplicationAt", s."duplicationLimit"
FROM "Subscriptions" s LEFT JOIN log l ON l.sub_id = s.id
GROUP BY s.id
HAVING s."duplicationUsed" <> COUNT(DISTINCT l.event_id)
    OR COUNT(l.sub_id) <> COUNT(DISTINCT l.event_id)
    OR COUNT(DISTINCT l.event_id) > s."duplicationLimit";
```

```sql
-- Q5. Bonus repetidos, huérfanos o con cantidad distinta
SELECT "subscriptionBonusOfUserId", COUNT(*) FROM "Users"
WHERE "isSubscriptionBonus" GROUP BY 1 HAVING COUNT(*) > 1;

SELECT b.id, o.id AS original_id, b."ticketsBought" AS bonus,
       o."ticketsBought" AS original, o.status AS original_validada,
       b."eventId", o."eventId" AS evento_original
FROM "Users" b LEFT JOIN "Users" o ON o.id = b."subscriptionBonusOfUserId"
WHERE b."isSubscriptionBonus"
  AND (o.id IS NULL OR NOT o.status OR b."ticketsBought" <> o."ticketsBought"
       OR b."eventId" <> o."eventId");

-- Q6. Límites distintos del plan
SELECT s.id, p."interval", s."duplicationLimit",
       CASE p."interval"::text WHEN 'month' THEN 1 WHEN 'quarter' THEN 3
            WHEN 'semester' THEN 6 WHEN 'year' THEN 12 ELSE 0 END AS limite_plan
FROM "Subscriptions" s JOIN "Plans" p ON p.id = s."planId"
WHERE s."duplicationLimit" <> CASE p."interval"::text WHEN 'month' THEN 1
      WHEN 'quarter' THEN 3 WHEN 'semester' THEN 6 WHEN 'year' THEN 12 ELSE 0 END;

-- Q7a. Compras POOL validadas con cantidad de números distinta
SELECT u.id, u."eventId", u."isSubscriptionBonus", u."isFromSubscription",
       u."ticketsBought", COUNT(r.id) AS asignados
FROM "Users" u
JOIN "Events" e ON e.id = u."eventId" AND e."raffleMode" = 'INCREMENTAL_POOL'
LEFT JOIN "RaffleNumbers" r ON r."userId" = u.id AND r."eventId" = u."eventId"
 AND r.status = 'ASSIGNED'
WHERE u.status
GROUP BY u.id HAVING u."ticketsBought" <> COUNT(r.id);

-- Q7b. Tickets huérfanos
SELECT r.id, r."eventId", r."userId", r.number
FROM "RaffleNumbers" r LEFT JOIN "Users" u ON u.id = r."userId"
WHERE r.status = 'ASSIGNED' AND (u.id IS NULL OR u."eventId" <> r."eventId");

SELECT p.id, p."purchaseId" FROM "EntryPasses" p
LEFT JOIN "Users" u ON u.id = p."purchaseId"
WHERE p."purchaseId" IS NOT NULL AND u.id IS NULL;

-- Q8. Bonus desde compra no validada o suscripción no pagada (estado actual)
SELECT b.id, o.status AS original_validada, s.id AS sub_id,
       s.status, s."paymentValidated"
FROM "Users" b
JOIN "Users" o ON o.id = b."subscriptionBonusOfUserId"
LEFT JOIN "Subscriptions" s ON s.id = b."subscriptionIdAtPurchase"
WHERE b."isSubscriptionBonus"
  AND (NOT o.status OR s.id IS NULL OR NOT s."paymentValidated");

-- Q9. Posibles duplicaciones manuales (requiere revisión humana)
SELECT id, dni, "eventId", "ticketsBought", "amountPaid", "createdAt"
FROM "Users"
WHERE status AND NOT "isSubscriptionBonus" AND NOT "isFromSubscription"
  AND COALESCE("paymentImage",'') = '' AND "ticketsBought" > 0;

-- Q10. Índices reales
SELECT indexname, indexdef FROM pg_indexes
WHERE tablename IN ('Users','RaffleNumbers');

-- Q11. Auto-inscripciones repetidas
SELECT "eventId", "subIdSnapshot", COUNT(*) FROM "Users"
WHERE "subIdSnapshot" IS NOT NULL GROUP BY 1,2 HAVING COUNT(*) > 1;
```

### Clasificación de casos

| Caso | Tratamiento |
|---|---|
| Q1, evento abierto, suscripción validada, saldo suficiente | Reconciliación automática con el servicio nuevo |
| Q1 con varios eventos abiertos y saldo insuficiente, o LEGACY ya generado | Revisión administrativa |
| Q2 con compra origen identificable y suscripción única | Reconciliar el log **sin crear tickets** (regla 5) |
| Q3 con original borrada | Revisión; reversión explícita si el admin la aprueba |
| Q4 `used` mayor que el log | Revisión; no bajar el contador automáticamente |
| Q6 límite mayor que el plan | Conservar (regla 6). Menor: revisar |
| Eventos cerrados | Solo auditoría y log, nunca tickets |
| Q9 sin vínculo con una compra origen, o sin suscripción identificable | No reparable sin evidencia adicional |

## 12. Matriz de escenarios (análisis estático)

| # | Escenario | Estado | Nota |
|---|---|---|---|
| 1 | Suscripción antes de comprar | SUPPORTED | Salvo LEGACY ya generado |
| 2 | Compra validada antes de suscribirse | BUG | CR1 |
| 3 | Compra pendiente antes de suscribirse | BUG | Snapshot `false` |
| 4 | Varias compras previas del evento actual | BUG | Ninguna se duplica |
| 5 | Compras posteriores en evento ya consumido | SUPPORTED | No consume otro uso |
| 6 | Nuevo evento sin saldo | SUPPORTED | Se valida sin bonus |
| 7 | Compra ya duplicada | SUPPORTED | Índice único y log (sujeto a H4) |
| 8 | Activación repetida | PARTIAL | Sin bonus dobles, pero reescribe el límite |
| 9 | Suscripción pendiente | BUG | P0-2 |
| 10 | Evento finalizado | BUG | P1-3 |
| 11 | Fallo al generar tickets | SUPPORTED | Rollback completo |
| 12 | Contador sin historial | BUG | P1-4 |
| 13 | Bonus sin consumo | PARTIAL | Solo se registra si se reprocesa la original |
| 14 | Validaciones concurrentes | SUPPORTED | Bloqueos de fila |
| 15 | Compra rechazada o cancelada | BUG | Solo hay borrado; consumo no revertido |
| 16 | Varias suscripciones | PARTIAL | P2-7 |
| 17 | Límites incrementados a mano | BUG | P1-1 |
| 18 | Reprocesamiento administrativo repetido | BUG | No existe; reenviar `status=true` no hace nada |
| 19 | Eventos solo QR | PARTIAL | Depende de configuración manual |
| 20 | Activación y validación simultáneas | BUG | La compra previa queda sin bonus en cualquier orden |

Ninguno fue probado en ejecución.

## 13. Alternativas

| Criterio | A: llamar lo existente | B: extraer a servicio | C: bonus como compra nueva | D: proceso persistente |
|---|---|---|---|---|
| Viabilidad | No tal cual: funciones privadas y bonus inline; revalidar no hace nada | Alta | Alta, es el modelo actual | Requiere cola o tabla y un ejecutor que no existen |
| Archivos | `user`, `subscription` | servicio nuevo, `user`, `subscription`, rutas | los de B | B más migración y worker |
| Complejidad | Baja en apariencia | Media | Baja sobre B | Alta |
| Regresión | Alta si se simula la petición | Media, acotable con pruebas | Baja | Media |
| Riesgo de duplicar | Alto si se altera `status` | Bajo | Bajo: índice único | Bajo si es idempotente |
| Producción | — | Cambio de código | Solo filas nuevas | Migración y proceso nuevo |
| Datos históricos | No | Sí | Sí, original intacta | Sí |
| Eventos QR | Igual que hoy | Respeta `autoTicketAssignment` | Igual | Igual |
| Concurrencia | Mala | Buena con el orden de bloqueo de §14 | Buena | Buena |
| Migraciones | No | No | No | Sí |
| Rollback | Difícil | Revertir despliegue | Borrar bonus y revertir su uso (requiere P1-2) | Más pasos |

**Recomendación: B + C.** D queda para después, si los reinicios dejan reprocesos pendientes con frecuencia. El propio estado («compra elegible sin bonus») sirve como lista de pendientes, así que el endpoint de reprocesamiento da la recuperación sin tabla nueva.

## 14. Solución recomendada

```mermaid
flowchart TD
  V[PUT users validacion] --> S[subscriptionDuplication.applyBonus]
  A[activacion de suscripcion, tras commit] --> R[reconcileSubscription]
  M[POST admin reprocesar] --> R
  R -->|una transaccion por compra| S
  S --> L[bloquear compra, evento, suscripcion]
  L --> G{elegible y abierta?}
  G -->|no| N[motivo en la respuesta]
  G -->|si| B[crear o reutilizar bonus]
  B --> T[assignAvailableTicketsToUser]
  T --> U[registrar uso]
```

Puntos de diseño:

1. **Elegibilidad al validar, no al comprar.** Resolver en ese momento la suscripción `paymentValidated`, `active` o `canceled_grace` y vigente. El snapshot queda como dato histórico y no se reescribe (regla 11).
2. **Compra elegible:** validada, no bonus, no auto-inscripción, modo ≠ `NONE`, `ticketsBought > 0`, sin bonus, evento abierto.
3. **Orden de bloqueo único:** compra → evento → suscripción. No llamar al servicio mientras `validatePayment` retiene `Client` y `Subscription`; ejecutarlo después de su commit para evitar interbloqueos.
4. **Carrera activación/validación:** la elegibilidad dinámica cubre la validación posterior al commit de la activación; la reconciliación posterior cubre las validaciones ya confirmadas. Queda una ventana si una validación lee la suscripción antes del commit y confirma después de la reconciliación: cerrarla haciendo que ambas bloqueen la fila `Client` al principio.
5. **Idempotencia:** índice único de bonus, comprobación en el log y saltar la asignación si ya hay números. Una violación del índice se trata como «ya aplicado».
6. **Los originales no se escriben.** El servicio solo los lee con bloqueo.
7. El bonus retroactivo guarda en `subscriptionIdAtPurchase` la suscripción que lo concede y lo indica en `autoNote`.

### Archivos y funciones a modificar

| Archivo | Cambio |
|---|---|
| `services/subscriptionDuplication.service.js` (nuevo) | Mover `validateSubscriptionDuplicationBenefit`, `registerSubscriptionDuplicationUsage`, límite y creación del bonus; añadir `reconcileSubscription` |
| `controllers/user.controller.js` | `update`: usar el servicio y comprobar evento abierto. `remove`: marcar `REVERTED` y recalcular |
| `controllers/subscription.controller.js` | `validatePayment` y `update`: llamar a la reconciliación, conservar el límite (`max(guardado, plan)`), control de propiedad y campos solo para admin |
| `routes/subscription.routes.js` | `PUT` y `DELETE` según rol; ruta admin de reprocesamiento |
| `services/autoEnroll.service.js` | Excluir eventos cerrados; asignar números en POOL |

`raffleNumber.controller.js` no necesita cambios.

### Plan incremental

1. **Contención:** P0-1 y P0-2 (autorización y filtro de estado).
2. **Diagnóstico:** correr Q1-Q11 en una copia y decidir los casos de revisión.
3. **Red de seguridad:** base de pruebas aislada con los escenarios 1-20, fijando el comportamiento actual.
4. **Refactor sin cambio funcional:** extraer el servicio.
5. **Reglas:** elegibilidad al validar, evento abierto, conservar límite, reversión al borrar.
6. **Reprocesamiento admin**, con modo simulación que solo liste.
7. **Retroactividad automática** al activar, detrás de un interruptor.
8. **Reconciliación histórica** revisada, sin tickets en eventos cerrados.

### Riesgos y bloqueadores

Decisiones del propietario antes de implementar:

- **Qué es «el evento actual».** No existe ese concepto. Propuesta: `status=true`, `endDate >= hoy` y no `FINALIZED`/`DRAWN`. Si hay varios abiertos y el saldo no alcanza, definir el orden (propuesta: `startDate` más próxima).
- **Zona horaria** del cierre: `endDate` es solo fecha y las suscripciones usan fecha y hora.
- **Renovación programada:** con qué suscripción y saldo se consume cerca del cambio.
- **LEGACY ya generado:** no dar bonus o definir números suplementarios.
- **Suscripción cancelada o vencida después de la compra:** si conserva el beneficio de una compra pendiente hecha cuando estaba vigente.

Riesgos técnicos: no hay pruebas; el índice de bonus debe verificarse en producción (Q10) antes de activar el reproceso; el pool tiene tope de 9984 y los bonus retroactivos pueden agotarlo, lo que haría fallar esa compra (las demás deben continuar, por eso una transacción por compra).
