# MP04 · Retroactividad automática y activación efectiva

- **Commit base:** `1843f10a88f679f62ca8e7a5766f15077452b731`
- **Fecha:** 2026-12-30
- **Reglas:** [BUSINESS_RULES.md](../subscriptions/BUSINESS_RULES.md)
- **Estado al publicar:** código desplegable con la retroactividad **deshabilitada**. Para habilitarla, ver §9.
- **Fuera de alcance:** reparar eventos históricos, panel y endpoint de reprocesamiento.

## 1. Arquitectura

```
Validar compra ──────────────┐
                             ├─> applySubscriptionBenefit ─> bonus + números + consumo
Activar suscripción ─> tarea ┘        (motor único de MP03)
Inicio de renovación ─> tarea
```

| Pieza | Responsabilidad |
|---|---|
| `services/subscriptionDuplication.service.js` | Motor único. Decide la suscripción otorgante y concede |
| `services/subscriptionBenefitQueue.service.js` | Disparador de activación, cola persistente y trabajador |
| `services/retroactiveSettings.service.js` | Interruptor y evento actual |
| `services/eventModality.service.js` | Eventos exclusivamente QR |
| `services/benefitSchema.service.js` | Comprueba que existan las tablas; si faltan, todo funciona como en MP03 |

### Escenarios

| Escenario | Cómo se resuelve | Elegibilidad |
|---|---|---|
| A. Compra validada antes de suscribirse | Tarea creada al activar | `RETROACTIVE` |
| B. Registrada antes, validada después | En la propia validación | `RETROACTIVE` |
| C. Comprada con suscripción vigente | En la validación, sin cambios | `ORDINARY` |
| D. Comprada con suscripción y validada tras vencer (RN16) | En la validación, sin cambios | `HISTORICAL` |
| E. Renovación que alcanza `startAt` | Tarea programada para esa fecha | `RETROACTIVE` |

C y D no dependen del interruptor ni del evento seleccionado.

## 2. Qué suscripción concede

1. Si la compra tiene suscripción original, solo cuenta esa. Si no concede (sin saldo, revocada), no se usa otra.
2. Si no tiene, se busca la suscripción del titular pagada y efectiva **ahora**, y solo para el evento seleccionado.
3. Más de una candidata: `AMBIGUOUS_SUBSCRIPTION`. Ninguna vigente, pero una vencida después de la compra: `RETROACTIVE_SUBSCRIPTION_EXPIRED`. Ambas van a revisión.

En la fila bonus, `subscriptionIdAtPurchase` es la **suscripción otorgante**. Si es retroactivo, `hadActiveSubscriptionAtPurchase=false` y no hay snapshot. La compra original no se modifica. Cada entrada de `duplicationLog` suma `grants`: compra, bonus, origen, elegibilidad, tickets y fecha.

## 3. Evento actual

| Método | Ruta (solo administrador) | Efecto |
|---|---|---|
| `GET` | `/api/subscriptions/retroactive-event` | Estado; `operational=true` si hoy concedería |
| `PUT` | `/api/subscriptions/retroactive-event` con `{ "eventId": 41 }` | Selecciona |
| `DELETE` | `/api/subscriptions/retroactive-event` | Desactiva la selección |

Se rechazan eventos inexistentes (404), cerrados, terminados, LEGACY ya generados o solo QR (409). Se guardan el administrador y la fecha del último cambio, no el historial de cambios. El estado del evento se vuelve a comprobar en cada concesión.

## 4. Activación y renovaciones

`onSubscriptionSaved` es el único disparador. Lo llaman los dos flujos que activan: `validatePayment` y la edición administrativa. Crear y renovar dejan la suscripción pendiente, así que pasan por uno de ellos.

La tarea se guarda en la **misma transacción** que la activación. El trabajador consulta la cola cada 15 segundos y procesa cada compra en su propia transacción: un fallo no afecta a la activación ni a las demás compras.

| Estado | Significado |
|---|---|
| `PENDING` | Espera su fecha o un reintento |
| `RUNNING` | Tomada, con arriendo de 5 minutos |
| `DONE` | Procesada. Los rechazos normales, como falta de saldo, están en `results` |
| `REVIEW` | Procesada con algún caso para revisar |
| `SKIPPED` | No correspondía; motivo en `outcome` |
| `FAILED` | 5 intentos fallidos; detalle en `lastError` |

- **Caídas:** un arriendo vencido se vuelve a tomar.
- **Varias instancias:** `FOR UPDATE SKIP LOCKED`; lotes de 20.
- **Reintentos:** a los 30 s, 1, 2 y 4 minutos.
- **Sin evento al empezar:** queda `SKIPPED / NO_EVENT_SELECTED_AT_START`. Elegir un evento después no la revive.
- **Renovaciones pagadas antes de MP04:** el trabajador las detecta cuando empiezan, siempre que sea después de seleccionar el evento. Las suscripciones ya en curso no se procesan en masa.

## 5. Bloqueos

Orden: cliente → compra → bonus → evento → selección → suscripción.

Validar una compra y activar una suscripción empiezan bloqueando al mismo cliente, así que se ejecutan una después de la otra. Si la compra va primero, la tarea la encuentra validada; si va primero la activación, la validación encuentra la suscripción. Si ambas llegan a la compra, el motor concede una sola vez.

Un conflicto de unicidad o interbloqueo revierte la transacción completa y la repite, hasta 3 veces. Dentro de una transacción del llamador, el error se propaga.

## 6. Correcciones pendientes de MP03

| Caso | Resultado |
|---|---|
| Evento repetido en el historial | `DUPLICATE_EVENT_USAGE`; bloquea eventos nuevos |
| Consumo revertido con bonus vivo | `REVERTED_USAGE_WITH_BONUS`; bloquea ese evento |
| Historial que cita un bonus inexistente | `LOGGED_BONUS_MISSING`; concede y avisa |
| Bonus existente con otro titular, evento, suscripción, cantidad o estado | `EXISTING_BONUS_MISMATCH` |
| Cambio real de plan con usos compensados | 409 `DUPLICATION_COMPENSATION_DECISION_REQUIRED` |

En el último caso, el administrador repite la petición con `confirmedDuplicationLimit` (entre el límite del plan nuevo y 12). El esquema no guarda la compensación por separado: se deduce de que el límite supere el del plan. **El panel actual no envía ese campo.**

Los casos de revisión se guardan en `SubscriptionBenefitReviews`, uno por compra y motivo. Los fallos técnicos quedan en la cola. Nada se normaliza ni se reduce automáticamente.

## 7. Eventos exclusivamente QR

`qrOnly: true` al crear o editar un evento. No genera números ni bonus y no puede ser el evento actual. Se rechaza (409) si ya tiene números asignados. Sin esa marca el evento sigue igual que siempre, también con `qrEnabled`. El motor nunca crea pases QR.

## 8. Migraciones y despliegue

`migrations/20261230200000-create-retroactive-benefit-tables.js` crea cuatro tablas: `RetroactiveBenefitSettings`, `SubscriptionBenefitJobs`, `SubscriptionBenefitReviews` y `EventModalities`.

Railway ejecuta `node app.js` y **no aplica migraciones**. El `sync()` del arranque crea tablas nuevas, pero no agrega columnas. Por eso MP04 usa solo tablas nuevas y ninguna columna en `Users`, `Events` o `Subscriptions`: esa columna habría dejado la aplicación sin funcionar hasta aplicarla a mano. `sync()` y la migración producen el mismo esquema y pueden ejecutarse en cualquier orden.

**Rollback:** poner el interruptor en `false`, o volver al commit base. Las tablas pueden quedarse. `down` borra configuración, cola y revisiones, no los bonus.

## 9. Habilitar antes del próximo sorteo

| Variable | Por defecto | Efecto |
|---|---|---|
| `SUBSCRIPTION_RETROACTIVE_ENABLED` | deshabilitada | Solo `true` habilita la retroactividad |

1. Tras desplegar, `GET /api/subscriptions/retroactive-event` debe responder `schemaReady: true`.
2. Comprobar el índice único en producción (§7 de MP03).
3. Ejecutar `node scripts/diagnoseSubscriptionCounters.js` (solo lectura).
4. Definir `SUBSCRIPTION_RETROACTIVE_ENABLED=true` en Railway.
5. Crear el evento y seleccionarlo **antes de abrir ventas o activar suscripciones**.
6. Confirmar `operational: true`.
7. Al terminar el sorteo, desactivar la selección.

Al habilitar, se procesan las activaciones pendientes que ocurrieron con ese mismo evento ya seleccionado.

## 10. Pruebas

| Ejecución | Resultado |
|---|---|
| `npm test` con PostgreSQL 18.4 real y aislado | 164 correctas, 0 fallidas |
| `npm test` sin PostgreSQL (las reales se omiten) | 113 correctas, 0 fallidas |

De las 113 anteriores se ajustaron los datos simulados (consulta del cliente; titular y estado del bonus) y una expectativa: el cambio de plan ya no parte de un límite compensado.

```
TEST_PG_PORT=55432 npm test
```

La suite se conecta solo a `127.0.0.1`, con usuario `jl_test` (`TEST_PG_USER` y `TEST_PG_PASSWORD` lo cambian), y crea y borra su propia base. No usa `.env`.

**Verificado en PostgreSQL real:** la prueba de aceptación (45 + 45 = 90 números distintos, un uso), activación y validación simultáneas (25 rondas), validaciones repetidas, dos eventos con un uso, tres trabajadores, cierre del evento durante la validación, rollback, índice único y asignación de números. Al quitar el bloqueo del cliente o `SKIP LOCKED`, las pruebas correspondientes fallan.

**Arranque real de `app.js`** sobre una base creada por el commit anterior: correcto con el interruptor apagado y encendido, sin cambios en las tablas existentes. El commit anterior también arranca después.

**No verificado:** datos reales de producción, varias instancias en procesos separados (se simularon en uno, con conexiones distintas), frontend y envío de correos.

## 11. Limitaciones y riesgos

- **Sin correo:** los números concedidos por la cola no se envían al cliente. En la validación de una compra sí se incluyen.
- **Seleccionar tarde:** las compras validadas de quien activó antes de la selección no se procesan solas. Quedan como `SKIPPED` para MP05.
- **Interruptor apagado durante una validación:** esa compra previa queda sin bonus y sin registro; MP05 deberá buscarla.
- Dos suscripciones efectivas a la vez van siempre a revisión.
- Borrar una compra no devuelve el uso (P1-2 de auditorías anteriores).
- `entry-passes/generate` acepta como origen cualquier compra, incluida una fila bonus. No se modificó.

## 12. Contratos para MP05

- **Reprocesar:** habilitar `ADMIN_REPROCESS` en `isSourceEnabled` y llamar a `applySubscriptionBenefit({ purchaseId, subscriptionId, source })`. Es idempotente y exige el evento seleccionado.
- **Reintentar una tarea:** `status='PENDING'`, `attempts=0`, `runAt=now()`. Para una `SKIPPED` por falta de evento, además `effectiveAt=now()`, con registro de quién lo autoriza.
- **Listar:** `SubscriptionBenefitReviews` con `status='OPEN'`; `SubscriptionBenefitJobs` en `FAILED`, `REVIEW` o `SKIPPED`.
- **Cerrar una revisión:** faltan campos para el administrador y la resolución.
