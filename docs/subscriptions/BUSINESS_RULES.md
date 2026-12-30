# Reglas de negocio · Duplicación por suscripción

> **Numeración provisional.** En el repositorio no existía una lista RN01-RN16. RN01-RN11 son las reglas confirmadas de MP01 en su orden original; RN12-RN15 son las restricciones de evento de MP02.1; RN16 es la retención del derecho. El propietario debe confirmar la numeración.

Zona horaria de negocio para todas las reglas: **America/Lima**.

| Regla | Enunciado | Estado tras MP02.1 |
|---|---|---|
| RN01 | La retroactividad solo aplica a compras elegibles del evento actual | Pendiente. Falta definir «evento actual» |
| RN02 | La duplicación retroactiva se ejecuta automáticamente al activar la suscripción | Pendiente |
| RN03 | Debe existir reprocesamiento administrativo idempotente | Pendiente |
| RN04 | Los eventos finalizados pueden auditarse y reconciliarse, sin tickets nuevos | Parcial: sin bonus nuevos al validar; la auto-inscripción no filtra eventos cerrados |
| RN05 | Los bonus existentes sin historial se reconcilian sin generar tickets | Pendiente |
| RN06 | Los incrementos administrativos de `duplicationLimit` se conservan | Parcial: el consumo los respeta; `validatePayment` y la edición de administrador los sobrescriben |
| RN07 | El consumo cuenta eventos distintos, no compras ni tickets | Aplicada, por suscripción |
| RN08 | Varias compras elegibles del mismo evento consumen un solo uso | Aplicada |
| RN09 | No duplicar una compra que ya recibió el beneficio | Aplicada; verificar el índice único en producción |
| RN10 | Preservar la generación de tickets y códigos | Respetada |
| RN11 | No alterar artificialmente el estado de una compra para reprocesarla | Respetada |
| RN12 | No generar bonus nuevos para eventos finalizados | Aplicada al validar |
| RN13 | No generar bonus en eventos LEGACY con números ya generados | Aplicada al validar |
| RN14 | Una renovación futura no concede beneficios antes de `startAt` | Aplicada |
| RN15 | No generar números de sorteo para eventos exclusivamente QR | **No aplicable hoy:** el modelo no identifica esos eventos |
| RN16 | Una compra registrada durante una suscripción pagada y vigente conserva el beneficio aunque se valide después del vencimiento natural, si el evento y el saldo lo permiten | Aplicada |

## Definiciones que usa el código

Son criterios de implementación, no reglas confirmadas. Cambiarlos requiere decisión del propietario.

| Concepto | Criterio actual |
|---|---|
| Evento finalizado | `status=false`, `raffleStatus` `FINALIZED` o `DRAWN`, o `endDate` anterior a hoy en Lima |
| Evidencia histórica | Snapshot de la compra con pago validado, estado permitido y fechas coherentes |
| Vencimiento natural | La suscripción llegó a su fin sin desactivación, sin corte anticipado y sin acortarse respecto del snapshot |

## Propuestas pendientes (no confirmadas)

- P-01: «evento actual» = activo, sin finalizar y con `endDate >= hoy`.
- P-02: ¿Una compra cubierta por una suscripción **reemplazada** antes de vencer conserva el derecho? Hoy va a revisión.
- P-03: ¿Honrar compras hechas antes de aprobarse el pago de la suscripción? Hoy no se conceden al validar.
- P-04: Registrar fecha de validación de pago y motivo de baja para distinguir revocación de vencimiento.
