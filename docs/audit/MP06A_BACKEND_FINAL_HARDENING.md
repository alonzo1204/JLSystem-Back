# MP06-A · Cierre del backend de beneficios

Base: `3f0fa42`. No se usó producción, no se enviaron correos y no se modificaron datos históricos. `SUBSCRIPTION_RETROACTIVE_ENABLED` sigue apagado por defecto. No hay columnas ni tablas nuevas.

## 1. Correcciones

### Destinatarios de los números

La compra es pública: cualquiera puede registrar una con el DNI de otra persona y su propio correo. Tres envíos mezclaban destinatarios:

| Envío | Defecto | Ahora |
|---|---|---|
| Aviso de bonus | Un correo con todos los números al titular y a los correos de sus compras | Solo al correo verificado del titular |
| Validación de compra | Números de la compra y del bonus a todos los correos usados con ese DNI en el evento, incluso de compras sin validar | Un correo por dirección, según la regla siguiente |
| Campaña masiva | Todos los números del DNI a todos sus correos | Un correo por dirección, según la regla siguiente |

**Regla** (`services/ticketRecipients.service.js`):

- El correo verificado del titular recibe todos los números de su DNI.
- El correo escrito en una compra recibe solo los números de esa compra. Nunca los bonus.

Si el titular no tiene un correo verificado, el bonus se concede igual, el aviso queda `FAILED` y se abre la revisión `NOTIFICATION_RECIPIENT_UNVERIFIED`.

También se corrigió:

- `/api/campaign` no exigía autenticación. Ahora requiere administrador.
- Las plantillas insertaban nombres, notas y eventos sin escapar. Ahora se escapan, y los enlaces solo admiten `http(s)`.
- Reenviar la verificación de correo fallaba siempre (faltaba el vencimiento). Los enlaces vencidos se aceptaban.

### Integridad

| Defecto | Corrección |
|---|---|
| Eliminar un cliente o un plan dejaba sus suscripciones sin titular o sin plan | `409` |
| Cambiar el intervalo de un plan alteraba los usos de quienes ya lo tenían | `409` |
| Una compra validada con números podía cambiar de DNI, evento o cantidad | `409` |
| Editar un evento podía sobrescribir su capacidad y bloquear las validaciones | Esos campos se ignoran |
| El modo del sorteo podía cambiar con números ya emitidos | `409` |
| Un bonus podía originar pases QR | `409` |
| Un cliente podía leer y editar el perfil de otro, y la respuesta incluía el hash de la contraseña | Solo el dueño o un administrador, sin hash |

### Suscripciones simultáneas

- Validar un pago vencía en silencio otra suscripción activa. Ahora responde `409`.
- Activar desde la edición cancelaba las demás del cliente, incluidas renovaciones futuras ya pagadas. Ya no cancela ninguna.
- El cruce se comprueba con el cliente bloqueado: dos activaciones simultáneas no pasan ambas.
- Una cancelada en gracia y pagada también cuenta como vigente.
- Una renovación que empieza cuando termina la anterior no se cruza.

Los cruces que ya existan no se tocan: siguen en `AMBIGUOUS_SUBSCRIPTION`. No impiden editar otros datos de la suscripción.

## 2. Códigos nuevos

| Código | HTTP | Ruta |
|---|---|---|
| `PURCHASE_HAS_ASSIGNED_NUMBERS` | 409 | `PUT` y `DELETE /api/users/:id` |
| `PURCHASE_IDENTITY_LOCKED` | 409 | `PUT /api/users/:id` |
| `CLIENT_DNI_LOCKED` | 409 | `PUT /api/clients/profile/:id` |
| `CLIENT_HAS_HISTORY` | 409 | `DELETE /api/clients/:id` |
| `PLAN_HAS_SUBSCRIPTIONS` | 409 | `DELETE /api/plans/:id` |
| `PLAN_TERMS_LOCKED` | 409 | `PUT /api/plans/:id` |
| `RAFFLE_MODE_LOCKED` | 409 | `PUT /api/events/:id` |
| `BONUS_NOT_VALID_FOR_ENTRY_PASS` | 409 | `POST /api/entry-passes/generate` |
| `NOTIFICATION_RECIPIENT_UNVERIFIED` | — | Motivo de revisión y `lastError` del aviso |

`SUBSCRIPTION_DATE_OVERLAP` y `SUBSCRIPTION_OVERLAP_DETECTED` ya existían y ahora cubren más casos. El contrato completo está en [ADMIN_BENEFITS_API.md](../subscriptions/ADMIN_BENEFITS_API.md).

## 3. Procedimientos

**Titular sin correo verificado.** Confirmar el correo con el cliente, verificarlo, reenviar el aviso y cerrar la revisión.

**Dos suscripciones que se cruzan.** Decidir con el cliente cuál se conserva. Corregir las fechas de la otra o darla de baja, y volver a validar.

**DNI equivocado.**

- Compra sin validar: se corrige con normalidad.
- Compra validada sin números, sin suscripción al comprar y sin cuenta con ese DNI: también.
- Resto de compras validadas: no hay cambio automático. Conservar la compra, documentar el caso y decidirlo antes del sorteo.
- Cliente: ningún endpoint cambia su DNI. No se migran identidades.

## 4. Propuesta de anulación (no implementada)

Requiere aprobación del propietario. Hoy una compra con bonus no se puede anular (`409`).

En una sola transacción, con el orden de bloqueo del motor (cliente, compra, bonus, evento, suscripción):

1. Rechazar si el evento está cerrado o sorteado.
2. Marcar la compra y su bonus como anulados, **sin borrarlos**, con administrador, motivo y fecha.
3. Resolver sus números según la decisión A.
4. Resolver el uso según la decisión B, conservando la entrada del historial.
5. Anular los pases QR sin usar. Si alguno se usó, rechazar.
6. Registrar la auditoría.

| Decisión | Opciones |
|---|---|
| A. Números | Liberarlos o retirarlos del sorteo. **Recomendado: retirarlos**, porque el cliente ya pudo recibirlos |
| B. Uso | Devolverlo solo si no queda otra compra del evento con bonus (**recomendado**), o nunca |
| C. Plazo | Hasta qué momento se admite |

Necesita un estado de anulación, por lo que habría que migrar el esquema.

## 5. Decisiones pendientes

- **P-02, suscripción reemplazada.** Al validar una nueva, la anterior *cancelada por el cliente* y aún en gracia termina en ese momento. No se transfieren usos. Sus compras validadas antes conservan el bonus; las que se validen después van a revisión como `SUBSCRIPTION_ENDED_EARLY`. Falta decidir si conservan el derecho.
- **P-05, anulación.** Ver §4.

## 6. Limitaciones

- `Client.isVerified` es la única evidencia. No distingue si lo activó el enlace o un administrador, y no prueba que el DNI pertenezca a quien registró la cuenta.
- En eventos LEGACY los números se agrupan por código. La campaña usa el correo guardado en cada número, no el de cada compra.
- Cancelar una suscripción `past_due` ya pagada la deja en gracia sin comprobar cruces. Ese estado solo lo asigna un administrador.
- `GET /api/clients/participation/:dni` permite a cualquier cliente autenticado consultar otro DNI, y `GET /api/users/code/:dni` es público. No se cambiaron por no afectar a los beneficios; conviene revisarlos.

## 7. Diagnóstico

```
node scripts/checkSubscriptionBenefitReadiness.js --database=<nombre>
```

- **Solo lectura:** cada comprobación corre en una transacción `READ ONLY` y PostgreSQL rechaza cualquier escritura.
- **No se conecta por descuido:** `--database` debe coincidir con `DB_NAME`. Una base no local exige además `--allow-remote`.
- Muestra recuentos e identificadores, sin credenciales, nombres, DNI ni correos.
- Salida: `0` sin `FAIL`, `1` con algún `FAIL`, `2` si no pudo ejecutarse.

| Área | Comprueba |
|---|---|
| `INSTALLATION` | Tablas y columnas, índice único del bonus, índices de la cola, interruptor |
| `EVENT` | Evento seleccionado y números disponibles |
| `DATA` | Eventos solo QR, contadores, cruces, tareas, revisiones y avisos |

El resumen separa la **instalación** (`preparada` o `con problemas`) del **evento** (`preparado`, `todavía no configurado` o `con problemas`). El interruptor se lee del entorno donde se ejecuta el script, que puede no ser el del servidor.

## 8. Revisión del motor

Las pruebas con PostgreSQL real cubren un bonus por compra, un uso por evento y suscripción, varias compras, compensaciones, evento seleccionado, reproceso, simulación, eventos cerrados, renovaciones futuras, RN16, recuperación tras reinicio, avisos después del commit, concurrencia y acceso administrativo. No se encontraron defectos nuevos en el motor. Sus únicos cambios son mover el registro de revisiones a `services/benefitReview.service.js` y encolar el aviso cuando el titular no está verificado.

## 9. Pruebas

| Ejecución | Resultado |
|---|---|
| `npm test` con PostgreSQL 18 real y aislado | 233 correctas, 0 fallidas |
| `npm test` sin PostgreSQL (las reales se omiten) | 118 correctas, 0 fallidas |

Son las 211 anteriores más 22. Se adaptaron las que esperaban varios destinatarios por aviso.

`app.js` arranca sobre una base nueva y el diagnóstico responde "instalación preparada, evento todavía no configurado".

**No verificado:** datos de producción, envío real de correos y el panel actual con los nuevos `409`.

## 10. Requisitos para el frontend

1. Mostrar `message` o `error` de cada `409` y decidir por `code`.
2. Ofrecer desactivar cuando no se pueda eliminar un cliente o un plan.
3. Ante un cruce de suscripciones, mostrar la que lo causa y pedir una decisión.
4. Enlazar la revisión `NOTIFICATION_RECIPIENT_UNVERIFIED` con la verificación del cliente y el reenvío.
5. No ofrecer pases QR en filas bonus.

## 11. Requisitos para habilitar producción

1. Ejecutar el diagnóstico contra producción, con autorización, y obtener la instalación preparada.
2. Resolver los `FAIL` y revisar los `WARNING`, en especial cruces y contadores.
3. Seleccionar el evento y repetir el diagnóstico hasta verlo preparado.
4. Ensayar con un evento de prueba.
5. Solo entonces, habilitar `SUBSCRIPTION_RETROACTIVE_ENABLED` en Railway.

**Rollback:** volver a `3f0fa42`. No hay cambios de esquema.
