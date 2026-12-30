# MP02 · Seguridad y contención de suscripciones

- **Commit base:** `61ffa18b8107e0f848da52b22ad426cc96ec0c03` (HEAD verificado; los hallazgos seguían presentes)
- **Fecha:** 2026-12-30
- **Estado:** publicado en `main` como `4057d04a20d23bc0ae8aa98d1f83f1af431acdc8` y desplegado
- **Actualización:** la regla de elegibilidad del §5 y los casos del §9 se revisaron en [MP02.1](MP02_1_SECURITY_AND_HISTORICAL_ELIGIBILITY.md) (RN16). Lo que sigue describe MP02 tal como se publicó.
- **Referencia:** [MP01](SUBSCRIPTION_DUPLICATION_AUDIT.md)

## 1. Antes de desplegar

Hay un cambio de comportamiento que no se puede deshacer por compra: **una compra pendiente cuya suscripción ya no es elegible al validarla se valida sin bonus**, y hoy no existe forma de concederlo después (llegará con MP03). Conviene revisar la cola de pendientes. Consulta de solo lectura, no ejecutada:

```sql
SELECT u.id, u.dni, u."eventId", u."ticketsBought",
       s.id AS sub_id, s.status, s."paymentValidated", s."endAt"
FROM "Users" u
JOIN "Subscriptions" s ON s.id = u."subscriptionIdAtPurchase"
WHERE NOT u.status AND NOT u."isSubscriptionBonus"
  AND u."subscriptionBenefitMode" <> 'NONE'
  AND (NOT s."paymentValidated"
       OR s.status NOT IN ('active','canceled_grace')
       OR s."startAt" > now() OR s."endAt" <= now()
       OR u."subscriptionSnapshot"->>'paymentValidated' = 'false');
```

Además, el hueco de autoactivación pudo haberse usado. MP02 lo cierra, pero no revisa el pasado. Punto de partida para revisarlo (heurística: los administradores también pueden activar sin comprobante):

```sql
SELECT id, "clientId", status, "startAt", "endAt", "updatedAt"
FROM "Subscriptions"
WHERE "paymentValidated" AND COALESCE("receiptImageUrl",'') = '';
```

## 2. Hallazgos corregidos

| Hallazgo | Corrección |
|---|---|
| P0-1 Activación y operaciones sin autorización | Control de rol y propiedad en el controlador; lista de campos permitidos al cliente; desactivar solo administrador |
| P0-2 Bonus con suscripción no pagada o desactivada | Filtro al tomar el snapshot y comprobación completa al validar la compra |

## 3. Archivos modificados

| Archivo | Cambio |
|---|---|
| `controllers/subscription.controller.js` | Nuevos `isAdmin`, `isOwner`, `canAccessClient`, `forbidden`, `updateOwnReceipt`; controles en `create`, `listByClient`, `getActiveByClient`, `cancel`, `renew`, `update`, `destroy` |
| `routes/subscription.routes.js` | `DELETE /:id` pasa a `verifyAdmin` |
| `utils/subscriptionEligibility.js` (nuevo) | `getBenefitBlockReason`, `getSnapshotBlockReason` |
| `controllers/user.controller.js` | `getSubscriptionSnapshotByDni` filtra pago y estado; `validateSubscriptionDuplicationBenefit` comprueba elegibilidad y titular; `update` devuelve `subscriptionBenefit.reason`; `create` ya no devuelve `subscriptionSnapshot` |
| `package.json` | Script `test` |
| `test/` (nuevo) | 38 pruebas |

No se tocó: `raffleNumber.controller.js`, la asignación de números, `registerSubscriptionDuplicationUsage`, el formato del log, los modelos, las migraciones ni los scripts. No hay dependencias nuevas.

## 4. Matriz de permisos

| Operación | Sin token | Cliente titular | Otro cliente | Administrador |
|---|---|---|---|---|
| `POST /` crear | 401 | Sí, nace pendiente | 403 | Sí |
| `GET /client/:id` y `/active` | 401 | Sí | 403 | Sí |
| `GET /`, `/active-clients`, `/pending-clients`, `/canceled` | 401 | 403 | 403 | Sí |
| `POST /:id/cancel` | 401 | Sí (`reason`) | 404 | Sí |
| `POST /:id/renew` | 401 | Sí (comprobante) | 404 | Sí |
| `PUT /:id` | 401 | Solo comprobante y solo si está pendiente | 404 | Completo, sin cambios |
| `DELETE /:id` | 401 | **403 (antes permitido)** | 403 | Sí |
| `POST /:id/validate-payment` | 401 | 403 | 403 | Sí |

La identidad sale del JWT (`req.user.id` y `req.user.role`). El `clientId` del cuerpo o de la URL solo se acepta si coincide, o si quien llama es administrador. En `PUT`, un campo no permitido rechaza la petición entera con 403 `FIELDS_NOT_ALLOWED`. En `create`, `renew` y `cancel` los campos extra se ignoran, como antes.

## 5. Reglas de elegibilidad

> **Sustituidas por MP02.1.** La regla 3 negaba el beneficio tras un vencimiento natural, contra RN16.

Se concede un **nuevo** bonus solo si, al validar la compra, se cumple todo:

1. `paymentValidated === true`.
2. `status` es `active` o `canceled_grace`.
3. `startAt <= ahora < endAt` (mediante `isEligible`).
4. El DNI del cliente titular coincide con el de la compra.
5. El snapshot de la compra no indica que estaba sin pagar o en otro estado. Si no hay snapshot detallado, decide el estado actual.

Al registrar una compra, el snapshot solo considera suscripciones que cumplen 1 a 3. Los snapshots ya guardados no se reescriben. Las reglas de cupo, evento ya consumido y modo `NONE` no cambian.

Una `canceled_grace` sin pago puede existir (cancelar una solicitud pendiente la deja en ese estado) y queda excluida por la regla 1.

## 6. Compatibilidad con el frontend

Revisado `JLSystem-Front-Admin` en su commit `e263870`, por lectura de código.

| Uso | Efecto |
|---|---|
| Cliente: crear plan (`registerplans`), consultar la activa, cancelar | Sin cambios: usa su propio `client.id` |
| Admin: listar, crear, validar, editar, eliminar | Sin cambios |
| `renew` | Está en el servicio; no encontré vistas que lo llamen |
| Modelos con `subscriptionSnapshot` | Sigue llegando en las consultas de administrador; desaparece de la respuesta pública de `POST /api/users` |
| `PUT /api/users/:id` | Campo nuevo y opcional `subscriptionBenefit.reason`; el panel no lo muestra |

Motivos posibles en `reason`: `SUBSCRIPTION_NOT_PAID`, `SUBSCRIPTION_STATUS_NOT_ELIGIBLE`, `SUBSCRIPTION_NOT_IN_PERIOD`, `SUBSCRIPTION_INVALID_DATES`, `SUBSCRIPTION_OWNER_MISMATCH`, `SNAPSHOT_NOT_PAID`, `SNAPSHOT_STATUS_NOT_ELIGIBLE`, y los que ya existían (`DUPLICATION_LIMIT_REACHED`, etc.). Recomendación: mostrarlo al validar, porque hoy el administrador no se entera de que no hubo bonus.

No se probó el frontend contra el backend modificado.

## 7. Pruebas

`npm test` (Node 24.19.0, `node:test`): **38 ejecutadas, 38 correctas, 0 omitidas**.

Contra una copia del código base, las mismas pruebas dan 11 correctas y 27 fallidas. No todos esos fallos son vulnerabilidades: algunos se deben a que la respuesta original no tiene `subscriptionBenefit.reason`.

| Tipo | Qué cubre |
|---|---|
| Integración HTTP con modelos simulados | Routers, middleware JWT y controladores reales. Los 15 casos pedidos: 1-8 y 15 en `subscription-authorization.test.js`; 9-14 en `subscription-bonus-eligibility.test.js` |
| Unitarias aisladas | No hay; la regla de elegibilidad se prueba a través de la API |
| Integración con PostgreSQL | **No ejecutada** |

La conexión está bloqueada en `test/helpers/app.js`; no se envían correos ni se llama a la auto-inscripción.

**No cubierto:** SQL real (los filtros del snapshot se comprueban sobre la consulta construida, no sobre filas), bloqueos y concurrencia, rollback real, asignación real de números (está simulada; el caso 14 solo verifica que se invoca igual) y el frontend.

## 8. Riesgos pendientes

**Condicionan lo corregido aquí**

- `middleware/auth.js` usa un secreto JWT por defecto. Si algún entorno no define `JWT_SECRET`, cualquiera puede firmar un token de administrador y saltarse todo lo anterior. Verificarlo en producción antes de dar P0-1 por cerrado.

**Fuera del alcance, sin cambios**

- `POST /api/users` (público) sigue devolviendo `hadActiveSubscriptionAtPurchase` y `subscriptionIdAtPurchase`, y el 409 de `FORCE` permite saber si un DNI tiene suscripción.
- El token de un cliente desactivado sigue sirviendo hasta caducar.
- `getActiveByClient` puede mostrar como vigente una `canceled_grace` sin pago (no concede beneficios).
- P1-1: `validatePayment` y la edición de administrador siguen imponiendo el límite del plan. El cliente ya no puede provocarlo.
- `duplicateEvent39SubscriptionBonus.js` usa su propia elegibilidad y no pasa por estas reglas. No ejecutarlo.
- Resto de P1 a P3 de MP01: borrado sin reversión, eventos cerrados, auto-inscripción sin números, campañas sin autenticación.
- Bonus concedidos antes de este cambio: no se modificaron.

## 9. Decisiones del propietario

| Caso | Aplicado | Decidir |
|---|---|---|
| Compra hecha con suscripción vigente que **venció** antes de validarla | Sin bonus | ¿Se honra el derecho adquirido al comprar? |
| La suscripción fue **reemplazada** (renovación o cambio de plan) antes de validar; el cliente sigue suscrito | Sin bonus: la compra apunta a la anterior | ¿Puede usar la nueva? |
| Compra registrada **antes de que se aprobara** el pago de la suscripción | Sin bonus, aunque se apruebe antes de validar la compra (antes sí lo daba) | Lo cubre la retroactividad de MP03 |
| Cliente desactivando su propia suscripción | Ya no puede; dispone de cancelar | Confirmar |

Los tres primeros casos conservan la compra y su snapshot intactos, así que se pueden reconciliar después.

## 10. Recomendación para MP03

1. Decidir los casos del §9 y qué es el «evento actual» (MP01 §14).
2. Extraer el servicio de duplicación y elegir en la validación la suscripción elegible del momento (resuelve el reemplazo).
3. Endpoint de administrador de reprocesamiento, idempotente y con modo simulación, antes de activar la retroactividad automática.
4. En el mismo ciclo: conservar el límite ajustado (P1-1) y revertir el consumo al borrar (P1-2).
5. Pruebas con PostgreSQL aislado para bloqueos, índice único y concurrencia.
