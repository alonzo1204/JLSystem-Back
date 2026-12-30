# JL System · Guía para decidir qué replicar

Revisión estática del backend. [Inventario de 101 rutas](RUTAS-JL.md) montadas en app.js, además de la bienvenida. Las prioridades suponen que el nuevo negocio vende participaciones para sorteos. No se ejecutaron operaciones sobre bases de datos, pagos ni mensajería. El código permite identificar capacidades y riesgos, pero no confirmar la configuración de producción.

## Mapa funcional y decisión sugerida

| Módulo | Rutas | Qué ofrece | Decisión inicial |
|---|---:|---|---|
| Administración | 1 | Inicio de sesión de administrador, bcrypt y JWT. Los permisos se aplican en las demás rutas. | Conservar y separar permisos de caja, soporte y control de ingreso si hay varios operadores. |
| Eventos | 9 | Código, fechas, precio, imagen, estado, capacidad, entradas por cupo, acceso público, exclusivo o mixto, QR y asignación automática. Listado público, disponibilidad, resumen por participante y Excel. | Conservar. Empezar con acceso público y una sola política de asignación. |
| Compras y participaciones, users | 8 | Registro público con documento, contacto, evento y comprobante. Pago completo o abonos, código por DNI, consultas administrativas por evento, edición, validación, eliminación y envío de QR. | Conservar pago completo y aprobación manual. Activar abonos solo si se venden en cuotas. Sustituir eliminación por anulación con motivo. |
| Números de sorteo | 8 | Generación por lote o reserva incremental de números, ampliación por bloques, asignación aleatoria, consultas individuales y agrupadas, reporte y Excel con elegibilidad. | Conservar un modo, consulta privada y exportación. |
| Clientes | 17 | Registro, verificación por correo, reenvío, verificación administrativa reversible, login, perfil, activación, cambio y recuperación de contraseña, historial, búsqueda por DNI y gestión administrativa. | Opcional para compra ocasional. Prioritario con membresías o historial recurrente. |
| Planes | 7 | Código, nombre, precio, moneda, periodicidad y cantidad de intervalos, catálogo activo, edición y desactivación. | Solo con suscripciones. |
| Suscripciones | 12 | Solicitud, comprobante, aprobación de pago, vigencia, listados por cliente y estado, renovación, cancelación, edición y eliminación. Inscripción automática y beneficios por plan. | Fase posterior salvo que la membresía sea el producto principal. |
| Pases de ingreso | 12 | Generación por compra, URL del QR, SVG, PDF individual o conjunto, mis pases, estado y canje administrativo. | Solo para controlar asistencia física. |
| Notificaciones de pago | 3 | Recepción PayCap con clave API y validación, detección de duplicados, almacenamiento separado, aviso Telegram y consulta por evento o pendientes. | Incorporar cuando revisar comprobantes sea un cuello de botella. |
| Campañas | 5 | Agrupa números y correos por DNI para envíos masivos. Inicio, progreso, pausa, reanudación y cancelación. | Posponer. Mantener el correo individual de confirmación. |
| Productos | 7 | Alta, edición, baja, consulta interna, catálogo público activo y selección JLO por tipo 7. | Independiente. Omitir si no hay catálogo. |
| Vehículos | 9 | Administración y listados públicos de nuevos y usados. | Independiente. Omitir salvo venta o exhibición de vehículos. |
| Marcas | 3 | Listar, agregar y eliminar marcas guardadas en data/brands.json. | Solo si el catálogo lo necesita. Llevar a PostgreSQL si hay varias instancias. |

## Cómo funciona una venta

1. El administrador configura el evento. El comprador consulta disponibilidad y registra sus datos sin que la ruta exija cuenta. Client es la cuenta y User es una operación de participación. Un mismo DNI puede tener varias operaciones.
2. En controllers/user.controller.js, create calcula la cantidad entera según importe y precio. Los abonos se acumulan por DNI y evento con reglas distintas según el modo. El registro queda pendiente aunque el importe cubra el precio. Conviene distinguir importe declarado, dinero confirmado y participación habilitada.
3. El administrador actualiza la compra. Al validar, el flujo contempla asignación automática y beneficios según configuración. La validación y la asignación pueden compartir transacción. El correo se intenta después de confirmar los cambios. Un fallo de correo debe poder reintentarse sin volver a emitir números.
4. El participante consulta sus números. El operador revisa resúmenes y exporta. No encontré una ruta que elija y registre al ganador. Si se realizará dentro del sistema, agregar cierre de ventas, lista congelada de elegibles, reglas de suplentes y acta de resultados.

### Qué modo de sorteo elegir

| Necesidad | Alternativa |
|---|---|
| Entregar todos los números al cierre | LEGACY genera en lote. Definir qué sucede con pagos tardíos y evitar una segunda generación. |
| Mostrar el número al aprobar la compra | INCREMENTAL_POOL genera bloques y asigna desde los disponibles. Conservar las transacciones, bloqueos e índices únicos por evento y número o secuencia de models/RaffleNumber.js. |

Para un sorteo con cupo fijo, usar un límite de venta explícito y comprobarlo dentro de la transacción. La capacidad de un bloque y el máximo sugerido son conceptos distintos del límite comercial. Si se elige un modo único, retirar las ramas del otro y documentar cuándo se reserva y cuándo se libera cada número.

### Membresías y acceso

- services/autoEnroll.service.js contempla dos momentos de inscripción, al configurar un evento elegible y al activar una suscripción. Usa la vigencia, la fecha de referencia del evento y las participaciones por cupo. Probar ambos órdenes y asegurar que se inscriba una sola vez.
- La inscripción incluida en la membresía y la duplicación de una compra adicional son beneficios separados. Se guarda la situación de la suscripción al comprar, el vínculo con la compra original y un registro de usos. El código contempla límites de 1, 3, 6 y 12 para mes, trimestre, semestre y año. Revisar el plan semanal y los intervalos múltiples antes de ofrecerlos. Centralizar estas reglas hoy repetidas en dos controladores.
- Hay renovación mediante ruta y campos de renovación automática. No identifiqué un proceso de cobro periódico. Presupuestarlo aparte si se requiere.
- EntryPass controla el ingreso con canje bajo bloqueo. RaffleNumber representa una oportunidad de ganar. Para un evento presencial sin sorteo, conservar eventos, compras y pases, omitiendo el generador de números y las campañas que dependen de él.

### Automatizaciones y herramientas internas

PayCap registra avisos y evita repetir el aviso a Telegram ante duplicados. La lectura de capturas tiene preprocesamiento, Tesseract, clasificación, parser de Yape y comparación. En services/OcrService.js las funciones findNotification y updateUser lanzan errores de implementación pendiente. Tampoco se observó inicio de workers/OcrWorker.js en app.js. Mantener revisión humana hasta validar conciliación, duplicados y casos ambiguos. Recibir una notificación por sí solo no demuestra qué compra corresponde.

En scripts/ hay exportación de suscripciones, reparación de números faltantes, procesamiento retroactivo de compras validadas y una duplicación específica del evento 39. Son utilidades operativas. No trasladar ajustes históricos como reglas generales.

## Mejoras antes de reutilizar el código

| Prioridad | Evidencia | Cambio y criterio de aceptación |
|---|---|---|
| Inmediata | routes/campaign.routes.js expone los cinco controles sin autenticación en Express. | Restringirlos a personal autorizado. Una solicitud anónima no debe iniciar ni detener correos. |
| Inmediata | middleware/auth.js comprueba el rol compartido. Por ejemplo, listByClient en controllers/subscription.controller.js usa el ID de la URL sin cotejar al titular. Hay consultas públicas por DNI y QR por código. | Derivar el cliente del token, comprobar propiedad en cada consulta y escritura, y usar enlaces privados de duración limitada para invitados. Probar con dos clientes distintos. |
| Inmediata | middleware/auth.js admite un secreto predeterminado. forgotPassword reemplaza la clave antes de enviar el correo. | Exigir configuración al arrancar, limitar intentos y usar enlace de un solo uso. Una solicitud sin completar debe conservar la contraseña anterior. |
| Alta | User.create incluye campos de req.body. La suma de abonos usa DNI y evento sin filtrar aprobación. | Aceptar solo campos permitidos, calcular precios en servidor y contabilizar abonos confirmados en una transacción. Definir tratamiento de sobrantes, rechazos y devoluciones. |
| Alta | Correos agrupados por DNI y evento en compras y campañas. | Verificar destinatarios antes de compartir el conjunto de números. Un correo nuevo sin verificar no debe recibir el historial de otra persona. |
| Alta | Hay dos Excel y bd.txt bajo control de versiones. | Revisar contenido y permisos, retirar datos reales si existen y excluir reportes futuros. No se verificó su contenido. |
| Alta | package.json no configura pruebas. app.js escucha antes de completar ambas sincronizaciones. | Crear ambiente de pruebas aislado, validar migraciones desde cero y anunciar disponibilidad cuando las dependencias necesarias estén listas. |
| Media | Controladores extensos, CORS fijo, tipo 7 fijo y configuración específica de JL. | Separar compras, pagos, asignación y beneficios en servicios. Configurar dominios y categorías por proyecto. Revisar el filtro JLO que no exige estado activo. |

## Propuesta de implementación

Mantendría Node.js, Express, Sequelize y PostgreSQL como aplicación modular. Usaría una base inicialmente si se omite PayCap. Separaría participante, compra, pago y número asignado. La cuenta sería opcional. Guardaría quién aprobó, anuló o reenvió cada operación y cuándo.

**Primera entrega** — Crear un evento, registrar un pago completo, aprobar o rechazar con motivo, asignar números únicos, enviar comprobación por correo, permitir consulta privada y exportar elegibles. Agregar pruebas de dos aprobaciones simultáneas, último cupo, reintento de correo y acceso entre clientes.

**Segunda entrega** — Elegir según la operación real. Incorporar abonos si hay cuotas, cuentas si se necesita historial, QR si hay puerta o PayCap si se necesita conciliación. Medir pendientes y tiempo de validación antes de invertir en OCR.

**Tercera entrega** — Añadir membresías si hay ventas recurrentes. Empezar con un solo beneficio y probar vencimientos, renovación, cancelación y reversión. Mantener catálogos y campañas fuera del alcance hasta confirmar su uso.
