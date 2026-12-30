# Reglas de negocio · Duplicación por suscripción

Numeración oficial confirmada por el propietario en MP03. Zona horaria de negocio: **America/Lima** (RN13).

| Regla | Enunciado | Estado tras MP03 |
|---|---|---|
| RN01 | Retroactividad únicamente para compras elegibles del evento actual | Pendiente (MP04) |
| RN02 | Duplicación retroactiva automática al activar una suscripción | Pendiente (MP04); el origen existe en el motor, deshabilitado |
| RN03 | Reprocesamiento administrativo idempotente | Pendiente (MP05); el motor ya es idempotente |
| RN04 | Nunca generar nuevos tickets ni bonus en eventos finalizados | Aplicada al bonus. La asignación de la compra original solo se bloquea en `FINALIZED`/`DRAWN` |
| RN05 | Un bonus sin registro de consumo se reconoce sin volver a generar tickets | Aplicada de forma preventiva en el motor; sin reparación masiva |
| RN06 | Conservar los incrementos administrativos de `duplicationLimit` | Aplicada: consumo, validación de pago y edición |
| RN07 | Se consume un beneficio por evento, no por compra ni por cantidad de tickets | Aplicada, por suscripción |
| RN08 | Todas las compras elegibles del mismo evento reciben bonus sin consumir más usos | Aplicada |
| RN09 | Una compra original no recibe más de un bonus de suscripción | Aplicada; verificar el índice único en producción |
| RN10 | Preservar la generación y asignación de tickets | Respetada |
| RN11 | No alterar el `status` de compras originales para reprocesarlas | Respetada |
| RN12 | El evento actual para retroactividad lo selecciona explícitamente un administrador autorizado | Pendiente (MP04). No se sustituye por ID, fecha ni estado |
| RN13 | La zona horaria de negocio es America/Lima | Aplicada a la fecha de fin del evento |
| RN14 | Una renovación pagada por anticipado concede beneficios solo desde su `startAt` | Aplicada |
| RN15 | Un evento LEGACY que ya generó sus números bloquea nuevos bonus y va a revisión | Aplicada |
| RN16 | Una compra hecha durante una suscripción pagada y vigente conserva el beneficio aunque se valide tras el vencimiento natural, si el evento y el saldo lo permiten | Aplicada |

## Regla técnica adicional

Los eventos exclusivamente QR no deben recibir números de sorteo. `qrEnabled` no indica que un evento sea solo QR.

**No aplicable hoy:** el modelo no distingue esos eventos. Ver la propuesta en [MP03](../audit/MP03_DUPLICATION_ENGINE.md).

## Fuera de alcance

Por decisión del propietario, **no se reparan sorteos históricos**: no se regeneran tickets ni se reconstruyen historiales de eventos anteriores.

## Definiciones que usa el código

Son criterios de implementación, no reglas confirmadas. Cambiarlos requiere decisión del propietario.

| Concepto | Criterio actual |
|---|---|
| Evento finalizado | `status=false`, `raffleStatus` `FINALIZED` o `DRAWN`, o `endDate` anterior a hoy en Lima |
| Evidencia histórica | Snapshot de la compra con pago validado, estado permitido y todas las fechas válidas y coherentes |
| Vencimiento natural | La suscripción llegó a su fin sin desactivación, sin corte anticipado y sin acortarse respecto del snapshot |
| Cambio legítimo de plan | El plan nuevo es distinto del anterior; repone `duplicationLimit` al del plan |

## Propuestas pendientes (no confirmadas)

- P-02: ¿Una compra cubierta por una suscripción **reemplazada** antes de vencer conserva el derecho? Hoy va a revisión.
- P-03: ¿Honrar compras hechas antes de aprobarse el pago de la suscripción? Hoy no se conceden al validar. Debe decidirse para RN02.
- P-04: Registrar fecha de validación de pago y motivo de baja para distinguir revocación de vencimiento.
