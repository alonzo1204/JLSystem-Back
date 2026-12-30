# MP05 · Control administrativo, recuperación y observabilidad

- **Commit base:** `0a2985d9866b788c79aa1fa6fc6d38ba56c97ee9`
- **Contrato para el frontend:** [ADMIN_BENEFITS_API.md](../subscriptions/ADMIN_BENEFITS_API.md)
- **Reglas:** [BUSINESS_RULES.md](../subscriptions/BUSINESS_RULES.md)
- **Estado al publicar:** la automatización sigue **deshabilitada** por defecto.
- **Fuera de alcance:** reparar eventos históricos y cambios en el frontend.

## 1. Cambios

| Pieza | Responsabilidad |
|---|---|
| `services/benefitReport.service.js` | Dashboard y listado de compras (solo lectura) |
| `services/benefitAdmin.service.js` | Reprocesamiento, tareas, revisiones, avisos y auditoría |
| `services/benefitNotification.service.js` | Bandeja de salida y envío de avisos |
| `services/benefitAudit.service.js` | Registro de decisiones |
| `utils/benefitFilters.js` | Validación de parámetros |
| `controllers/` y `routes/subscriptionBenefits.*` | 14 endpoints, todos tras `verifyAdmin` |

El motor de MP03 sigue siendo el único que concede.

## 2. Reprocesamiento

- `ADMIN_REPROCESS` está habilitado. **No depende de `SUBSCRIPTION_RETROACTIVE_ENABLED`**: es una acción explícita y auditada, limitada al evento seleccionado y abierto. Sin evento seleccionado no concede nada.
- El motor comprueba selección y cierre del evento dentro de cada transacción, incluso para anotar un bonus existente.
- La simulación usa el mismo código del motor en una transacción `READ ONLY`: PostgreSQL rechaza cualquier escritura. No toma bloqueos.
- La ejecución usa una transacción por compra, con un máximo de 50 por petición.
- Los campos desconocidos se rechazan. No existe `force` ni se puede elegir la suscripción otorgante.

## 3. Compras sin bonus

El estado se calcula en SQL, sin N+1. Es una estimación: una prueba comprueba, para una compra de cada estado, que coincide con el motor. `diagnosis` indica la causa probable (selección tardía, automatización apagada, tarea fallida, etc.). Nada se aplica solo.

Con 50.000 compras, 20.000 clientes y 10.000 suscripciones en la máquina local: dashboard en 0,7 s y listado entre 0,3 y 0,7 s.

## 4. Tareas

- **Tramos:** cada toma procesa hasta 25 compras o 60 segundos y devuelve la tarea a la cola, sin gastar intentos. El arriendo se renueva antes de cada compra; si otra instancia la tomó, la primera se detiene.
- **Fallos parciales:** la pasada termina con las demás compras y después se reintenta.
- **`results`:** máximo 100 compras, conservando antes las que requieren revisión.
- **Reintento:** solo `FAILED`, `REVIEW` y `SKIPPED`. Autoriza un evento concreto en `SubscriptionBenefitTaskStates`; `effectiveAt` no cambia. Si la selección cambia, la tarea no procesa el otro evento. Reactivar la suscripción anula la autorización.
- Una tarea `REVIEW` exige cerrar antes sus revisiones.

## 5. Revisiones

`OPEN`, `RESOLVED` y `DISMISSED`. Cerrar no concede. Si el motor detecta de nuevo el mismo caso, una `RESOLVED` se reabre con registro de auditoría; una `DISMISSED` sigue cerrada, pero señalada (`recurredAfterClosure`).

## 6. Auditoría

`SubscriptionBenefitAudits` registra selección, cambio y desactivación del evento, reprocesamientos, reintentos, cierres y reaperturas, reenvíos y límites confirmados al cambiar de plan. Se guarda en la misma transacción que la operación. El reprocesamiento abarca varias transacciones: se registra antes de empezar (`STARTED`) y se completa al final. No contiene DNI, correos, tokens ni comprobantes.

## 7. Avisos

- El motor guarda un aviso por bonus en la misma transacción que lo concede. Si se revierte, no hay aviso.
- Los bonus de la validación ordinaria no generan aviso: ya van en su propio correo.
- Se espera un minuto para reunir las compras de un cliente en un correo. Si una tarea dura más, puede haber más de un correo, con bonus distintos.
- 5 intentos con espera creciente. Un fallo nunca revierte el bonus.
- **No hay entrega exactamente una vez.** Si el proceso cae durante el envío, el aviso queda `UNCERTAIN` y no se repite solo.
- Destinatarios: el correo del titular y el de las compras con bonus. No se usan otros registros hechos con el mismo DNI, porque la ruta de compra es pública.
- El envío no depende del interruptor de retroactividad.

## 8. Compensaciones

El conflicto `DUPLICATION_COMPENSATION_DECISION_REQUIRED` ahora también aparece si el consumo supera el límite del plan nuevo. Antes ese cambio dejaba un límite inferior a lo consumido. El consumo se vuelve a comprobar al guardar. Las compensaciones existentes no se modifican.

## 9. Compras con bonus

**Cambio de comportamiento:** eliminar una compra con bonus, o el propio bonus, responde `409`. Antes se borraban ambos y el historial quedaba citando filas inexistentes. Tampoco se pueden cambiar su evento, DNI ni cantidad.

**Procedimiento:** no hay una vía de anulación. Si hay que anular una compra con bonus, conservarla, documentar el caso fuera del sistema y decidir antes del sorteo qué hacer con sus números. Las reglas de anulación (usos, números y otras compras del mismo uso) deben definirse en MP06.

## 10. Migraciones y despliegue

`migrations/20261231000000-create-benefit-admin-tables.js` crea cuatro tablas: `SubscriptionBenefitAudits`, `SubscriptionBenefitTaskStates`, `SubscriptionBenefitReviewResolutions` y `SubscriptionBenefitNotifications`.

Railway no aplica migraciones. `sync()` crea las tablas al arrancar, y por eso **no se agregó ninguna columna** a las existentes. Una prueba verifica que `sync()` y la migración producen el mismo esquema. Si faltan las tablas, la validación de compras y los beneficios ordinarios siguen funcionando.

**Rollback:** volver al commit base. Se comprobó que arranca con las tablas nuevas presentes. Dos efectos: no se enviarán los avisos pendientes, y una tarea a medio procesar volverá a empezar (sin duplicar bonus).

## 11. Pruebas

| Ejecución | Resultado |
|---|---|
| Antes de los cambios, PostgreSQL 18 real y aislado | 164 correctas |
| `npm test` con PostgreSQL 18 real y aislado | 211 correctas, 0 fallidas |
| `npm test` sin PostgreSQL (las reales se omiten) | 115 correctas, 0 fallidas |

De las 164 anteriores se adaptaron dos: la que afirmaba que `ADMIN_REPROCESS` no estaba habilitado, y la del esquema, que ahora incluye las tablas nuevas.

**Arranque real de `app.js`** sobre una base creada por el commit anterior, con el interruptor apagado y encendido: correcto, sin cambios en las columnas de las tablas existentes.

**No verificado:** datos de producción, envío real de correos, varias instancias en procesos separados y el panel actual.

## 12. Compatibilidad con el frontend

Las rutas existentes conservan su forma. El panel actual debe manejar tres respuestas `409`: al eliminar compras con bonus, al editar sus datos protegidos y al cambiar de plan (§8). `confirmedDuplicationLimit` sigue sin enviarse desde el panel.

## 13. Riesgos pendientes

- El panel no existe: hasta MP06, estas operaciones se hacen con un cliente HTTP y token de administrador.
- Sin reglas de anulación para compras con bonus (§9).
- Dos suscripciones efectivas a la vez no se pueden resolver desde la API: hay que corregir una de ellas.
- Cambiar el DNI de un cliente lo separa de sus compras. No se modificó.
- `POST /api/entry-passes/generate` acepta una fila bonus como origen (pendiente desde MP04).
- Conviene confirmar en producción el índice único de bonus (§7 de MP03).

## 14. Requisitos para MP06

1. Panel Angular sobre [ADMIN_BENEFITS_API.md](../subscriptions/ADMIN_BENEFITS_API.md).
2. Reglas del propietario para anular una compra con bonus.
3. Decisión sobre P-02 (suscripción reemplazada antes de vencer).
4. Ensayo completo con un evento de prueba antes de habilitar la automatización.
