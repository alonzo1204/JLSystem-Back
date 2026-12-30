# API · Administración de beneficios

Contrato para el panel administrativo (Angular). Backend: MP05 y MP06-A.

## 1. Convenciones

- **Base:** `/api/subscriptions/benefits`, salvo que se indique otra ruta.
- **Autorización:** todos los endpoints exigen `Authorization: Bearer <JWT>` con rol `admin`. Sin token o con uno inválido: `401`. Otro rol: `403`.
- **Fechas:** ISO 8601 en UTC en las respuestas. Los filtros `from` y `to` son días `AAAA-MM-DD` de America/Lima, ambos inclusive.
- **Paginación:** `limit` (1 a 100, por defecto 25) y `offset` (desde 0). Respuesta: `{ "count": 120, "limit": 25, "offset": 0, "rows": [] }`, donde `count` es el total filtrado.
- **Errores:** `{ "message": "...", "code": "..." }` y, a veces, datos adicionales. Usa `code` para decidir, no `message`.
- **Campos desconocidos** en el cuerpo: `400`. No existe `force`.
- **`reason` y `note`:** obligatorios, de 5 a 500 caracteres. Quedan en la auditoría: no incluyas datos personales.

### Errores comunes

| HTTP | `code` | Significado |
|---|---|---|
| 400 | `INVALID_PARAMETER` | `field` indica cuál |
| 400 | `EVENT_ID_REQUIRED`, `INVALID_TARGET` | Falta `eventId`, o no hay exactamente un destino |
| 404 | `*_NOT_FOUND` | No existe |
| 409 | `NO_EVENT_SELECTED` | No hay evento actual |
| 409 | `EVENT_NOT_SELECTED` | El `eventId` no es el actual; incluye `currentEventId`. Recarga el panel |
| 409 | `EVENT_CLOSED`, `EVENT_ENDED`, `LEGACY_NUMBERS_ALREADY_GENERATED`, `QR_ONLY_EVENT` | El evento ya no admite beneficios |
| 503 | `SCHEMA_NOT_READY` | Faltan las tablas; reiniciar el servicio las crea |

## 2. Resumen de endpoints

| Método | Ruta | Uso |
|---|---|---|
| GET | `/dashboard` | Resumen del evento actual |
| GET | `/purchases` | Compras y su beneficio |
| POST | `/reprocess/preview` | Simular |
| POST | `/reprocess` | Reprocesar |
| GET | `/tasks`, `/tasks/:id` | Tareas |
| POST | `/tasks/:id/retry` | Reintentar una tarea |
| GET | `/reviews`, `/reviews/:id` | Revisiones |
| POST | `/reviews/:id/close`, `/reviews/:id/reopen` | Cerrar o reabrir |
| GET | `/notifications` | Avisos por correo |
| POST | `/notifications/:id/retry` | Reenviar un aviso |
| GET | `/audits` | Auditoría |
| GET, PUT, DELETE | `/api/subscriptions/retroactive-event` | Evento actual |
| PUT | `/api/subscriptions/:id` | Cambio de plan y compensaciones |
| POST, PUT | `/api/events`, `/api/events/:id` | Modalidad QR |

## 3. Evento actual y automatización

Ruta: `/api/subscriptions/retroactive-event`. `GET` consulta, `PUT` con `{ "eventId": 41 }` selecciona y `DELETE` desactiva. Los tres devuelven:

```json
{
  "automationEnabled": false,
  "schemaReady": true,
  "operational": false,
  "blockReason": null,
  "event": { "id": 41, "name": "Sorteo", "eventCode": "EVT-ABC123" },
  "changedByAdminId": 1,
  "changedAt": "2026-12-31T15:00:00.000Z"
}
```

- `automationEnabled` depende de una variable del servidor; el panel no puede cambiarla.
- `operational: true` indica que hoy se conceden beneficios automáticos.
- Con la automatización apagada, el reprocesamiento manual **sí funciona**.

Aquí el error de esquema también es `503 SCHEMA_NOT_READY`, y `eventId` inválido devuelve `400` sin `code`.

## 4. Dashboard

`GET /dashboard`

```json
{
  "event": { "id": 41, "name": "Sorteo", "eventCode": "EVT-ABC123" },
  "automation": {
    "automationEnabled": true, "schemaReady": true, "operational": true,
    "blockReason": null, "changedByAdminId": 1,
    "changedAt": "2026-12-31T15:00:00.000Z", "adminSchemaReady": true
  },
  "purchases": {
    "total": 6, "eligible": 2, "withBonus": 1,
    "potentiallyEligibleWithoutBonus": 1,
    "byStatus": {
      "APPLIED": 1, "POTENTIALLY_ELIGIBLE": 1, "PENDING_VALIDATION": 1,
      "BLOCKED": 1, "NOT_ELIGIBLE": 1, "REVIEW": 1
    },
    "withoutBonusByDiagnosis": {
      "NO_TASK": 1, "AUTOMATION_DISABLED": 0, "TASK_PENDING": 0,
      "TASK_FAILED": 0, "EVENT_SELECTED_LATE": 0, "VALIDATED_WITHOUT_BENEFIT": 0
    }
  },
  "tickets": { "original": 21, "originalValidated": 18, "bonus": 5 },
  "subscriptions": { "consumedBenefit": 1 },
  "tasks": { "PENDING": 0, "RUNNING": 0, "DONE": 3, "REVIEW": 1, "SKIPPED": 0, "FAILED": 0 },
  "reviews": { "OPEN": 1, "RESOLVED": 0, "DISMISSED": 0 },
  "notifications": { "PENDING": 0, "SENDING": 0, "SENT": 2, "FAILED": 0, "UNCERTAIN": 0, "SKIPPED": 0 },
  "blockReasons": [{ "status": "BLOCKED", "reason": "DUPLICATION_LIMIT_REACHED", "count": 1 }]
}
```

- Las compras bonus nunca cuentan como originales.
- `eligible` = `withBonus` + `potentiallyEligibleWithoutBonus`.
- **Sin evento:** responde `200` con `event: null`, `automation.blockReason: "NO_EVENT_SELECTED"` y `null` en `purchases`, `tickets`, `subscriptions`, `tasks`, `reviews` y `notifications`.
- `tasks` suma las del evento, las que están en cola y las que no llegaron a tener evento si su suscripción sigue vigente.

## 5. Compras

`GET /purchases`. Solo el evento actual; `eventId` es opcional y debe coincidir.

| Filtro | Valores |
|---|---|
| `eventId`, `purchaseId`, `subscriptionId` | Entero. `subscriptionId` busca la original y la otorgante |
| `dni` | Exacto |
| `benefitStatus` | Ver tabla siguiente |
| `validated`, `requiresReview` | `true` o `false` |
| `reason` | Código exacto, p. ej. `DUPLICATION_LIMIT_REACHED` |
| `diagnosis` | Ver §5.2 |
| `from`, `to` | Fecha de compra |

```json
{
  "event": { "id": 41, "name": "Sorteo", "eventCode": "EVT-ABC123" },
  "count": 1, "limit": 25, "offset": 0,
  "rows": [{
    "purchaseId": 500,
    "client": { "id": 12, "firstName": "Ana", "lastName": "Prueba", "dni": "10000001" },
    "purchasedAt": "2026-12-31T15:00:00.000Z",
    "validated": true,
    "validationStatus": "PENDING",
    "originalTickets": 5, "bonusTickets": 5, "bonusUserId": 501,
    "originalSubscriptionId": null, "grantingSubscriptionId": 9,
    "benefitStatus": "APPLIED", "blockReason": null, "diagnosis": null,
    "taskId": 3, "requiresReview": false, "openReviews": 0,
    "appliedAt": "2026-12-31T16:00:00.000Z",
    "source": "ADMIN_REPROCESS",
    "eligibility": "RETROACTIVE",
    "usage": "NEW_USAGE"
  }]
}
```

- `validated` es lo que decide el beneficio. `validationStatus` es el estado del reconocimiento del comprobante y puede no coincidir.
- `client.id` es `null` si el DNI no tiene cuenta.
- `usage`: `NEW_USAGE` (gastó un uso), `EVENT_ALREADY_CONSUMED` (el evento ya estaba consumido) o `null` (el historial no lo menciona).
- `source`: `PURCHASE_VALIDATION`, `SUBSCRIPTION_ACTIVATION`, `RENEWAL_EFFECTIVE_START`, `ADMIN_REPROCESS`, o `null` en bonus antiguos.

### 5.1 Estados y acciones

| `benefitStatus` | Significado | Acción en el panel |
|---|---|---|
| `APPLIED` | Tiene bonus | Ninguna. No ofrecer eliminar |
| `POTENTIALLY_ELIGIBLE` | Validada, cubierta y con saldo, sin bonus | Simular y reprocesar |
| `PENDING_VALIDATION` | Sin validar | Validar la compra |
| `BLOCKED` | Hay suscripción, pero no puede conceder | Ver `blockReason` |
| `NOT_ELIGIBLE` | No corresponde. **No es un error** | Ninguna |
| `REVIEW` | Caso ambiguo | Abrir la revisión |

El estado es una **estimación** para orientar. La respuesta exacta la da la simulación.

### 5.2 Diagnóstico

Solo en `POTENTIALLY_ELIGIBLE`:

| `diagnosis` | Causa probable |
|---|---|
| `EVENT_SELECTED_LATE` | El evento se eligió después de activar la suscripción |
| `NO_TASK` | La suscripción se activó sin dejar tarea |
| `AUTOMATION_DISABLED` | Hay tarea, pero la automatización está apagada |
| `TASK_PENDING` | Está en cola. Esperar |
| `TASK_FAILED` | La tarea agotó sus intentos |
| `VALIDATED_WITHOUT_BENEFIT` | Se validó sin conceder el beneficio |

## 6. Simulación y reprocesamiento

Destino: `eventId` y **uno** de `purchaseId`, `clientId` o `dni`.

`POST /reprocess/preview`

```json
{ "eventId": 41, "clientId": 12 }
```

```json
{
  "simulation": true, "scope": "CLIENT",
  "event": { "id": 41, "name": "Sorteo", "eventCode": "EVT-ABC123" },
  "summary": {
    "evaluated": 3, "eligible": 2, "alreadyDuplicated": 0,
    "pendingValidation": 1, "blocked": 0, "review": 0, "notEligible": 0,
    "failed": 0, "bonusTickets": 8, "newUsages": 1, "reviewReasons": {}
  },
  "subscriptions": [
    { "subscriptionId": 9, "duplicationLimit": 4, "currentUsed": 0, "projectedUsed": 1 }
  ],
  "purchases": [{
    "purchaseId": 500, "outcome": "ELIGIBLE", "reason": null,
    "requiresReview": false, "reviewReason": null,
    "subscriptionId": 9, "eligibility": "RETROACTIVE",
    "bonusUserId": null, "bonusTickets": 5, "consumesNewUsage": true
  }],
  "nextAfterPurchaseId": null
}
```

`POST /reprocess`

```json
{ "eventId": 41, "clientId": 12, "reason": "Selección tardía del evento" }
```

Misma forma, con `simulation: false`, `auditId`, `stoppedBy` y `summary.applied` en lugar de `summary.eligible`. No incluye `subscriptions`.

- **La simulación no reserva nada.** Al ejecutar se evalúa todo otra vez, y el resultado puede ser distinto.
- `outcome`: `ELIGIBLE` (simulación), `APPLIED` (ejecución), `ALREADY_DUPLICATED`, `PENDING_VALIDATION`, `BLOCKED`, `REVIEW`, `NOT_ELIGIBLE` o `ERROR`.
- `consumesNewUsage` se evalúa por compra. El total real es `summary.newUsages`: varias compras del evento comparten un uso.
- **Máximo 50 compras por petición.** Si `nextAfterPurchaseId` no es `null`, repite la petición enviándolo como `afterPurchaseId`.
- Un `200` puede incluir compras con `ERROR`: esas se revirtieron por completo y pueden repetirse.
- `stoppedBy`: el evento cambió o se cerró a mitad. Lo ya aplicado se conserva. Si no se aplicó nada, responde `409` con `auditId`.
- Repetir la operación no duplica bonus.

Errores propios: `404 PURCHASE_NOT_FOUND`, `404 CLIENT_NOT_FOUND`, `409 PURCHASE_NOT_IN_EVENT`, `409 PURCHASE_IS_BONUS`.

## 7. Tareas

`GET /tasks`. Filtros: `status`, `outcome`, `eventId`, `subscriptionId`, `clientId`, `dni`. No se limita al evento actual.

```json
{
  "id": 3, "subscriptionId": 9, "source": "SUBSCRIPTION_ACTIVATION",
  "status": "FAILED", "outcome": "ATTEMPTS_EXHAUSTED", "eventId": 41,
  "attempts": 5, "runAt": "2026-12-31T15:08:00.000Z",
  "effectiveAt": "2026-12-31T15:00:00.000Z", "leaseUntil": null,
  "lastError": "Compra #500: ...", "finishedAt": "2026-12-31T15:08:01.000Z",
  "createdAt": "2026-12-31T15:00:00.000Z", "updatedAt": "2026-12-31T15:08:01.000Z",
  "evaluated": 3, "applied": 2, "failed": 1,
  "authorizedByAdminId": null, "authorizedAt": null, "authorizedEventId": null,
  "client": { "id": 12, "firstName": "Ana", "lastName": "Prueba", "dni": "10000001" },
  "retryable": true
}
```

`evaluated`, `applied` y `failed` son `null` si aún no se procesó. `GET /tasks/:id` agrega `results` (hasta 100 compras) y `audits`.

| `status` | Reintentar | Notas |
|---|---|---|
| `PENDING` | No | En cola, con `runAt` como próxima ejecución |
| `RUNNING` | No (`TASK_RUNNING`) | Si el proceso cayó, se recupera sola |
| `DONE` | No | Usa el reprocesamiento si hace falta |
| `REVIEW` | Sí, sin revisiones abiertas | Si las hay: `TASK_HAS_OPEN_REVIEWS` con `reviewIds` |
| `SKIPPED`, `FAILED` | Sí | Motivo en `outcome` |

`POST /tasks/:id/retry`

```json
{ "eventId": 41, "reason": "Corregida la causa del fallo" }
```

Responde `{ "task": { ... }, "automationEnabled": true }`. El administrador autoriza la tarea **para ese evento**: si después se selecciona otro, termina en `SKIPPED / AUTHORIZED_EVENT_CHANGED`. Con `automationEnabled: false` queda en espera; en ese caso ofrece el reprocesamiento por cliente.

## 8. Revisiones

`GET /reviews`. Filtros: `status`, `reason`, `eventId`, `purchaseId`, `clientId`, `dni`, `recurred`.

```json
{
  "id": 7, "purchaseId": 500, "reason": "AMBIGUOUS_SUBSCRIPTION",
  "source": "ADMIN_REPROCESS", "subscriptionId": null, "eventId": 41,
  "status": "RESOLVED", "occurrences": 1, "recurredAfterClosure": false,
  "createdAt": "2026-12-31T15:00:00.000Z", "updatedAt": "2026-12-31T17:00:00.000Z",
  "purchase": { "ticketsBought": 5, "validated": true },
  "client": { "id": 12, "firstName": "Ana", "lastName": "Prueba", "dni": "10000001" },
  "lastClosure": {
    "status": "RESOLVED", "adminId": 1,
    "resolvedAt": "2026-12-31T17:00:00.000Z", "note": "Verificado con el titular"
  }
}
```

`GET /reviews/:id` agrega `audits`. `purchase` y `client` son `null` si la compra ya no existe.

| `status` | Acciones | Si el caso reaparece |
|---|---|---|
| `OPEN` | Cerrar | Suma `occurrences` |
| `RESOLVED` | Reabrir | Vuelve a `OPEN` sola |
| `DISMISSED` | Reabrir | Sigue cerrada, con `recurredAfterClosure: true` |

- `POST /reviews/:id/close` con `{ "status": "RESOLVED", "note": "..." }` o `DISMISSED`. Error: `409 REVIEW_ALREADY_CLOSED`.
- `POST /reviews/:id/reopen` con `{ "note": "..." }`. Error: `409 REVIEW_ALREADY_OPEN`.
- **Cerrar una revisión no concede el bonus.** Después hay que simular y reprocesar.
- Muestra las descartadas que reaparecieron con `?status=DISMISSED&recurred=true`.

## 9. Avisos por correo

`GET /notifications`. Filtros: `status`, `eventId`, `clientId`, `purchaseId`. Hay un aviso por bonus; los del mismo cliente y evento salen en un solo correo.

**Solo se envían al correo verificado del titular.** Si no lo tiene, el aviso queda `FAILED` con `lastError: "NOTIFICATION_RECIPIENT_UNVERIFIED"` y se abre una revisión con ese motivo. El bonus no se pierde. Para resolverlo: verificar el correo del cliente (`POST /api/clients/:id/verify`), reenviar el aviso y cerrar la revisión.

```json
{
  "id": 4, "bonusUserId": 501, "purchaseId": 500, "eventId": 41, "clientId": 12,
  "status": "FAILED", "attempts": 5, "runAt": "2026-12-31T16:31:00.000Z",
  "lastError": "550 [correo] rechazado", "sentAt": null,
  "createdAt": "2026-12-31T16:00:00.000Z", "updatedAt": "2026-12-31T16:16:00.000Z"
}
```

`POST /notifications/:id/retry` con `{ "reason": "..." }` responde `{ "id": 4, "status": "PENDING" }`. Solo para `FAILED` y `UNCERTAIN`; en otro estado, `409 NOTIFICATION_NOT_RETRYABLE`. En `UNCERTAIN` el correo pudo haber salido: **pide confirmación, el cliente podría recibirlo dos veces**.

## 10. Auditoría

`GET /audits`. Filtros: `action`, `adminId`, `eventId`, `targetType` (`EVENT`, `PURCHASE`, `CLIENT`, `TASK`, `REVIEW`, `SUBSCRIPTION`, `NOTIFICATION`) y `targetId`.

```json
{
  "id": 20, "action": "REPROCESS", "adminId": 1, "eventId": 41,
  "targetType": "CLIENT", "targetId": 12, "reason": "Selección tardía del evento",
  "details": { "state": "COMPLETED", "summary": {}, "results": [] },
  "createdAt": "2026-12-31T16:00:00.000Z"
}
```

Acciones: `EVENT_SELECTED`, `EVENT_CHANGED`, `EVENT_CLEARED`, `REPROCESS`, `TASK_RETRY`, `REVIEW_RESOLVED`, `REVIEW_DISMISSED`, `REVIEW_REOPENED`, `NOTIFICATION_RETRY`, `DUPLICATION_LIMIT_CONFIRMED`. `adminId: null` significa que lo registró el sistema. Un `REPROCESS` con `state: "STARTED"` quedó interrumpido: repetirlo es seguro.

## 11. Compensaciones al cambiar de plan

`PUT /api/subscriptions/:id` con `{ "planId": 3 }` responde `409` cuando:

- la suscripción tiene un límite mayor que el de su plan actual (usos compensados), o
- ya consumió más usos de los que concede el plan nuevo.

```json
{
  "message": "...",
  "code": "DUPLICATION_COMPENSATION_DECISION_REQUIRED",
  "currentLimit": 4,
  "previousPlanLimit": 1,
  "newPlanLimit": 3,
  "currentCompensation": 3,
  "duplicationUsed": 2,
  "minLimit": 3,
  "maxLimit": 12
}
```

Muestra los datos, pide el límite **total** y repite la misma petición:

```json
{ "planId": 3, "confirmedDuplicationLimit": 6 }
```

- Debe ser un entero entre `minLimit` y `maxLimit`. Fuera de ese rango se repite el `409`.
- `minLimit` es el mayor entre el límite del plan nuevo y los usos consumidos.
- Sugerencia inicial: `newPlanLimit + currentCompensation`, sin salir del rango.
- La decisión queda auditada como `DUPLICATION_LIMIT_CONFIRMED`.
- Sin cambio de plan, `confirmedDuplicationLimit` se ignora: no sirve para regalar usos.
- `409 DUPLICATION_USAGE_CHANGED`: se consumió un uso durante la edición. Recarga y reintenta.

## 12. Compras protegidas

| Operación | Respuesta |
|---|---|
| `PUT /api/users/:id` que cambia `eventId`, `dni` o `ticketsBought` de una compra con bonus, o del bonus | `409 PURCHASE_HAS_BONUS` |
| `PUT /api/users/:id` que cambia esos campos en una compra validada con números | `409 PURCHASE_HAS_ASSIGNED_NUMBERS` |
| `PUT /api/users/:id` que cambia el `dni` de una compra validada de un cliente registrado, o cubierta por una suscripción | `409 PURCHASE_IDENTITY_LOCKED` |
| `DELETE /api/users/:id` en un evento tradicional con números ya generados | `409 PURCHASE_HAS_ASSIGNED_NUMBERS` |
| `DELETE /api/users/:id` de una compra con bonus | `409 PURCHASE_HAS_BONUS` con `bonusUserId` |
| `DELETE /api/users/:id` de un bonus | `409 SUBSCRIPTION_BONUS_PROTECTED` con `bonusUserId` |

En estas rutas el texto viene en `error`, no en `message`. Reenviar los mismos valores no es un cambio.

**Cambio respecto a antes:** eliminar una compra con bonus borraba ambos. El panel debe mostrar el conflicto.

Al validar una compra, `raffleEmail.recipients` lista las direcciones que recibieron correo y `raffleEmail.withheldTickets` cuántos números no se enviaron por falta de un correo verificado.

### Otras protecciones

| Operación | Respuesta |
|---|---|
| `PUT /api/clients/profile/:id` con otro `dni` | `409 CLIENT_DNI_LOCKED` |
| `DELETE /api/clients/:id` con suscripciones o compras validadas | `409 CLIENT_HAS_HISTORY`. Ofrecer desactivar |
| `DELETE /api/plans/:id` con suscripciones | `409 PLAN_HAS_SUBSCRIPTIONS`. Ofrecer desactivar |
| `PUT /api/plans/:id` que cambia `interval` o `intervalCount` con suscripciones | `409 PLAN_TERMS_LOCKED` |
| `PUT /api/events/:id` que cambia `raffleMode` con números o bonus | `409 RAFFLE_MODE_LOCKED` (texto en `error`) |
| `POST /api/entry-passes/generate` con el `purchaseId` de un bonus | `409 BONUS_NOT_VALID_FOR_ENTRY_PASS` |

- `PUT /api/events/:id` ignora `ticketsGenerated` y `raffleCurrentCapacity`.
- `/api/campaign/*` exige rol `admin`. `POST /start` agrega `withheldTickets`, y `totalUsers` cuenta envíos: un DNI puede tener varios.
- `/api/clients/profile/:id` y `/change-password/:id`: solo el propio cliente o un administrador (`403`).

### Suscripciones que se cruzan

| Operación | Respuesta |
|---|---|
| `POST /api/subscriptions/:id/validate-payment` | `409 SUBSCRIPTION_DATE_OVERLAP` con `overlappingSubscriptionId` |
| `PUT /api/subscriptions/:id` que activa o cambia fechas | `409 SUBSCRIPTION_OVERLAP_DETECTED` con `overlappingSubscription` (`id`, `startAt`, `endAt`) |

Ninguna operación cancela otra suscripción activa por su cuenta: el administrador decide cuál conservar. Las renovaciones que empiezan al terminar la anterior no se cruzan. Validar un pago sí termina la suscripción que el cliente había cancelado y seguía en gracia.

## 13. Modalidad QR

`POST /api/events` y `PUT /api/events/:id` aceptan `qrOnly: true | false`. `GET /api/events/:id` lo devuelve. Un evento solo QR no genera números ni bonus y no puede ser el evento actual. Si ya tiene números: `409 EVENT_HAS_RAFFLE_NUMBERS`. `qrEnabled` es independiente: no significa "solo QR".

## 14. Flujos recomendados

1. **Compra sin bonus:** `/purchases?benefitStatus=POTENTIALLY_ELIGIBLE` → simular → confirmar → reprocesar.
2. **Tarea fallida:** ver `lastError` → corregir → reintentar.
3. **Revisión:** abrir → corregir la causa → cerrar con nota → simular → reprocesar.

Refrescar el dashboard tras cada acción. Para sondeo, 30 segundos es suficiente: la cola se consulta cada 15.
