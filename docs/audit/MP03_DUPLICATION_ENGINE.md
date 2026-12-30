# MP03 · Motor central de duplicaciones

- **Commit base:** `05b4e57fd9da08674189370ce1b7d9bd21acd5f1`
- **Fecha:** 2026-12-30
- **Reglas:** [BUSINESS_RULES.md](../subscriptions/BUSINESS_RULES.md)
- **Fuera de alcance:** la reparación de sorteos históricos. No se regeneran tickets ni se reconstruyen historiales.

## 1. Arquitectura

```
PUT /api/users/:id (user.controller)      transacción: la abre, confirma y revierte
  ├─ asigna tickets de la compra original
  └─ applySubscriptionBenefit            services/subscriptionDuplication.service.js
       ├─ utils/subscriptionEligibility  elegibilidad, evento, límite por plan
       └─ assignAvailableTicketsToUser   raffleNumber.controller, sin cambios
```

El servicio es el único código de la API que crea bonus y escribe el consumo. No hay dependencias circulares: `raffleNumber.controller` no importa el servicio. Se le sigue cargando con `require` diferido.

### Funciones extraídas de `user.controller.js`

| Antes | Ahora |
|---|---|
| `validateSubscriptionDuplicationBenefit` | Dentro del motor |
| `registerSubscriptionDuplicationUsage` | `registerUsage` |
| Bloque de creación del bonus | `createBonus` |
| `assignTicketsIfNecessary` (closure) | Función exportada del servicio |
| `normalizeDuplicationLog`, `getActiveDuplicationUsages`, `DUPLICATION_STATUS` | Servicio |
| `getDuplicationLimitByPlan` (duplicada en dos controladores) | `utils/subscriptionEligibility.js` |

## 2. Contrato

```js
applySubscriptionBenefit({ purchaseId, subscriptionId, source, expectedEventId, transaction })
```

| Parámetro | Uso |
|---|---|
| `purchaseId` | Compra original, ya validada (`status=true`) |
| `subscriptionId` | Opcional. Si no coincide con la de la compra: `SUBSCRIPTION_MISMATCH` |
| `source` | `PURCHASE_VALIDATION`. `SUBSCRIPTION_ACTIVATION`, `ADMIN_REPROCESS` y `RENEWAL_EFFECTIVE_START` responden `SOURCE_NOT_ENABLED` |
| `expectedEventId` | Evento que el llamador tiene bloqueado: detecta un cambio de evento al validar |
| `transaction` | La del llamador. El servicio **no** la confirma ni la revierte. Sin ella abre una propia |

Resultado:

| Campo | Significado |
|---|---|
| `evaluated` | `false` si la compra nunca llevaría bonus |
| `applied` | Se creó un bonus en esta llamada |
| `alreadyExisted` | La compra ya tenía el beneficio |
| `reason` | Motivo de rechazo, o `null` |
| `requiresReview`, `review` | `review` = `{reason, source, purchaseId, subscriptionId, eventId, evaluatedAt}`, listo para persistir |
| `purchaseId`, `bonusUserId`, `subscriptionId`, `eventId` | Identificadores |
| `bonusTickets`, `assignment` | Cantidad y asignación hecha |
| `consumedNewUsage`, `duplicationUsed`, `duplicationLimit` | Consumo |

Los rechazos se devuelven; los fallos lanzan excepción para que la transacción se revierta.

La respuesta HTTP de la validación conserva los mismos campos.

## 3. Reglas de consumo

Orden de evaluación:

1. Si la compra ya tiene bonus o figura en el historial, no se repite.
2. Sin bonus previo: estado del evento, elegibilidad y titular.
3. Si el evento ya consta en el historial: bonus sin consumir otro uso, aunque el saldo sea cero. El contador no se escribe.
4. Si el evento tiene bonus reales sin anotar: se anota el consumo una vez. El contador nunca disminuye.
5. Evento nuevo: el contador debe coincidir con el historial y quedar saldo, contando también los bonus sin anotar de otros eventos.

| Motivo nuevo | Situación | Revisión |
|---|---|---|
| `UNRECORDED_BONUS_USAGE` | Bonus sin anotar impiden conceder otro uso | Sí |
| `EXISTING_BONUS_MISMATCH` | El bonus existente es de otra suscripción, evento o titular | Sí |
| `SUBSCRIPTION_MISMATCH` | Se pidió otra suscripción | Sí |
| `LEGACY_NUMBERS_ALREADY_GENERATED` | Ya existía; ahora pide revisión | Sí |

El formato de `duplicationLog` no cambia.

### Compensaciones (`duplicationLimit`)

Antes, **cualquier** edición de administrador de una suscripción reponía el límite del plan, además de la revalidación del pago. Ahora solo se sube un límite menor que el del plan, y solo un cambio real de plan lo repone. No se otorgan compensaciones automáticas. Un cambio real de plan sí reemplaza una compensación.

## 4. Vencimiento, cancelación y revocación

| Caso | Huella en los datos | Beneficio de compras ya hechas |
|---|---|---|
| Vencimiento natural | `endAt` pasado, sin cortes | Se conserva |
| Cancelación del cliente | `canceled_grace`, `endAt` intacto | Se conserva |
| Desactivación administrativa | Marca en `notes` | Se pierde |
| Reemplazo o corte anticipado | `canceledAt` anterior a `endAt`, o `endAt` adelantado | Revisión |

No se puede distinguir una revocación hecha después del fin, ni desactivar una ya `canceled_expired` deja marca. No se inventa ese dato (P-04).

Las fechas inválidas o ausentes ya no pasan la comprobación: `createdAt` y `subscriptionCheckedAt` son obligatorias.

## 5. Otras rutas que podrían generar bonus

| Ruta | Resultado |
|---|---|
| `POST /api/users` | Sobrescribe los campos de bonus |
| `PUT /api/users/:id` | Descarta los campos de bonus; usa el motor |
| Auto-inscripción | Crea filas `isFromSubscription`, no bonus. Sin cambios |
| `scripts/duplicateEvent39SubscriptionBonus.js` | Usa reglas propias. La ejecución queda bloqueada salvo `ALLOW_HISTORICAL_BONUS_SCRIPT=true`; el análisis no cambia |
| Otros scripts | Generan números, no crean bonus |

No se ejecutó ningún script.

## 6. Suscripciones inconsistentes

Diagnóstico de solo lectura (no ejecutado):

```
node scripts/diagnoseSubscriptionCounters.js
```

Abre una transacción `READ ONLY` y lista las suscripciones pagadas sin vencer con `DUPLICATION_COUNTER_MISMATCH` o `UNRECORDED_BONUS_USAGE`.

Resolución individual prevista en MP05: comparar historial y bonus, decidir el valor correcto, registrar quién y por qué, y reprocesar con `ADMIN_REPROCESS`. No se borran usos.

## 7. Concurrencia

Orden de bloqueos: compra → evento → suscripción → bonus.

| Escenario | Protección por diseño | Verificado en PostgreSQL |
|---|---|---|
| Misma compra dos veces | Bloqueo de la compra; índice único | No |
| Dos compras, misma suscripción y evento | Bloqueo del evento y de la suscripción | No |
| Dos eventos, un uso restante | Bloqueo de la suscripción | No |
| Compra mientras se cierra el evento | Bloqueo del evento | No |
| Generación LEGACY mientras se valida | Nuevo: la generación bloquea el evento y responde 409 si cambió el total de cupos | No |

El algoritmo de números no cambia.

### Índice único

Comprobar en producción (solo lectura):

```sql
SELECT indexname, indexdef FROM pg_indexes
WHERE tablename = 'Users' AND indexdef ILIKE '%subscriptionBonusOfUserId%';
```

Debe aparecer un índice `UNIQUE`. No se requiere ninguna migración en MP03.

## 8. Archivos modificados

| Archivo | Cambio |
|---|---|
| `services/subscriptionDuplication.service.js` (nuevo) | Motor |
| `controllers/user.controller.js` | Delega en el servicio |
| `controllers/subscription.controller.js` | Conserva compensaciones; límite por plan compartido |
| `controllers/raffleNumber.controller.js` | Comprobación con bloqueo en la generación LEGACY |
| `utils/subscriptionEligibility.js` | Fechas, motivos de revisión, límite por plan |
| `scripts/diagnoseSubscriptionCounters.js` (nuevo) | Diagnóstico |
| `scripts/duplicateEvent39SubscriptionBonus.js` | Bloqueo de ejecución |
| `test/subscription-duplication-engine.test.js` (nuevo) | Pruebas |
| `docs/` | Reglas y este informe |

## 9. Pruebas

`npm test`: **113 ejecutadas, 113 correctas**. Las 82 anteriores pasan sin cambios.

Todas usan **modelos simulados**. **PostgreSQL: no ejecutada** (no hay instancia local). No están verificados el SQL real, los bloqueos, la concurrencia, el rollback efectivo, el índice único, la asignación real de números ni el frontend. Las pruebas de rollback comprueban que se invoca, no su efecto.

## 10. Limitaciones y riesgos

- Los casos de revisión no se guardan: quedan en la respuesta y en el log. Persistirlos requiere una tabla (migración).
- La comprobación LEGACY compara el total de cupos: no detecta cambios que lo dejen igual.
- El bloqueo de la suscripción incluye la fila del plan (ya ocurría): serializa validaciones del mismo plan.
- `POST /api/users` aún acepta campos de OCR, QR y `paymentNotificationId` del cliente.
- P1-2 (borrar una compra no revierte el consumo) sigue abierto. Es conservador: el uso queda gastado.

## 11. Requisitos para MP04

1. **Evento actual (RN12):** configuración explícita por administrador.
2. **Regla de evidencia para retroactividad (RN02, P-03):** las compras anteriores a la activación no tienen snapshot pagado, así que el motor las rechazaría. Falta definir qué compras son elegibles y añadir esa regla para `SUBSCRIPTION_ACTIVATION`, además de habilitar el origen.
3. **Enlace compra–suscripción:** el motor exige `subscriptionIdAtPurchase`; en retroactividad hay que aportar la suscripción sin reescribir el snapshot.
4. **Eventos solo QR:** hoy no se distinguen. Propuesta: columna explícita (por ejemplo `raffleEnabled`, por defecto `true`) mediante migración, consultada por el motor y la asignación. Mientras tanto, `autoTicketAssignment=false` evita números en la validación.
5. Probar concurrencia con un PostgreSQL aislado antes de activar procesos automáticos.

## 12. Despliegue

- Sin migraciones ni variables nuevas. `JWT_SECRET` se configura igual que en MP02.1.
- Un push a `main` despliega en Railway.
- Comprobar el arranque y el índice único (§7). No hacer compras reales para probar.
