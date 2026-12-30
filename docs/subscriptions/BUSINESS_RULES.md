# Reglas de negocio · Duplicación por suscripción

Numeración oficial confirmada por el propietario en MP03. Zona horaria de negocio: **America/Lima** (RN13).

| Regla | Enunciado | Estado tras MP05 |
|---|---|---|
| RN01 | Retroactividad únicamente para compras elegibles del evento actual | Implementada; requiere habilitación |
| RN02 | Duplicación retroactiva automática al activar una suscripción | Implementada; requiere habilitación |
| RN03 | Reprocesamiento administrativo idempotente | Aplicada: por compra o por cliente, solo en el evento actual y sin depender del interruptor |
| RN04 | Nunca generar nuevos tickets ni bonus en eventos finalizados | Aplicada al bonus. La asignación de la compra original solo se bloquea en `FINALIZED`/`DRAWN` |
| RN05 | Un bonus sin registro de consumo se reconoce sin volver a generar tickets | Aplicada de forma preventiva en el motor; sin reparación masiva |
| RN06 | Conservar los incrementos administrativos de `duplicationLimit` | Aplicada. Un cambio real de plan con compensación exige decisión explícita |
| RN07 | Se consume un beneficio por evento, no por compra ni por cantidad de tickets | Aplicada, por suscripción |
| RN08 | Todas las compras elegibles del mismo evento reciben bonus sin consumir más usos | Aplicada |
| RN09 | Una compra original no recibe más de un bonus de suscripción | Aplicada; verificar el índice único en producción |
| RN10 | Preservar la generación y asignación de tickets | Respetada |
| RN11 | No alterar el `status` de compras originales para reprocesarlas | Respetada |
| RN12 | El evento actual para retroactividad lo selecciona explícitamente un administrador autorizado | Aplicada. No se sustituye por ID, fecha ni estado |
| RN13 | La zona horaria de negocio es America/Lima | Aplicada a la fecha de fin del evento |
| RN14 | Una renovación pagada por anticipado concede beneficios solo desde su `startAt` | Aplicada; al empezar se evalúa el evento actual |
| RN15 | Un evento LEGACY que ya generó sus números bloquea nuevos bonus y va a revisión | Aplicada |
| RN16 | Una compra hecha durante una suscripción pagada y vigente conserva el beneficio aunque se valide tras el vencimiento natural, si el evento y el saldo lo permiten | Aplicada |

## Regla técnica adicional

Los eventos exclusivamente QR no deben recibir números de sorteo. `qrEnabled` no indica que un evento sea solo QR.

**Aplicada:** se marcan con `qrOnly`. Sin esa marca, el evento conserva su comportamiento.

La retroactividad se habilita con `SUBSCRIPTION_RETROACTIVE_ENABLED` y la selección del evento. Ver [MP04](../audit/MP04_AUTOMATIC_RETROACTIVE_BENEFITS.md). Las herramientas administrativas están en [MP05](../audit/MP05_ADMIN_BENEFIT_CONTROL.md).

## Fuera de alcance

Por decisión del propietario, **no se reparan sorteos históricos**: no se regeneran tickets ni se reconstruyen historiales de eventos anteriores.

## Definiciones que usa el código

Son criterios de implementación, no reglas confirmadas. Cambiarlos requiere decisión del propietario.

| Concepto | Criterio actual |
|---|---|
| Evento finalizado | `status=false`, `raffleStatus` `FINALIZED` o `DRAWN`, o `endDate` anterior a hoy en Lima |
| Evidencia histórica | Snapshot de la compra con pago validado, estado permitido y todas las fechas válidas y coherentes |
| Vencimiento natural | La suscripción llegó a su fin sin desactivación, sin corte anticipado y sin acortarse respecto del snapshot |
| Compra retroactiva | Sin suscripción original; la cubre la única suscripción del titular pagada y efectiva en el momento de evaluarla |
| Evento seleccionado tarde | Si se elige después del inicio efectivo de la suscripción, sus compras ya validadas no se procesan solas |
| Venció antes de validar una compra previa | No se presume derecho: va a revisión |
| Cambio legítimo de plan | El plan nuevo es distinto del anterior; repone `duplicationLimit` al del plan. Si hay compensación, o el consumo lo supera, exige un límite confirmado |
| Compra con bonus | No se elimina ni cambia de evento, DNI o cantidad hasta que existan reglas de anulación |

## Propuestas pendientes (no confirmadas)

- P-02: ¿Una compra cubierta por una suscripción **reemplazada** antes de vencer conserva el derecho? Hoy va a revisión. Detalle en [MP06-A](../audit/MP06A_BACKEND_FINAL_HARDENING.md).
- P-03 (resuelta por MP04): las compras hechas antes de aprobarse el pago se tratan como retroactivas en el evento actual.
- P-04: Registrar fecha de validación de pago y motivo de baja para distinguir revocación de vencimiento.
- P-05: ¿Qué ocurre con el uso, los números y el resto de compras al anular una compra con bonus? Propuesta en [MP06-A](../audit/MP06A_BACKEND_FINAL_HARDENING.md), sin implementar.
