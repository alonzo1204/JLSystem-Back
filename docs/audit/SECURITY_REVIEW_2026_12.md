# Revisión de seguridad del backend (31/12/2026)

Punto de partida: informe externo BOLA / IDOR.

## Informe externo

| Punto | Estado |
| --- | --- |
| A. `/clients/profile/:id` | Ya estaba protegido. Con prueba |
| B. `/entry-passes/me` y sus PDF y QR | **Abierto hasta ahora.** El DNI sale de la cuenta; se ignora el de la URL |
| C. `/raffle-numbers/dni/:dni` | Ya estaba protegido. Se cerró un salto con espacios en el DNI |
| D. `/subscriptions/client/:id/active` | Ya estaba protegido. Con prueba |

## Otros problemas corregidos

- Registrarse con el DNI de otro más un espacio daba acceso a sus datos. El DNI se valida y se compara exacto.
- Un parámetro inválido en `/entry-passes/me` o `/events/:id` cerraba el proceso.
- `POST /users` aceptaba campos internos (OCR, pago vinculado, QR). Solo toma los datos del comprador.
- Si la base fallaba al comprobar la cuenta, el acceso se concedía.
- Las sesiones se comprueban contra la base: cambiar la contraseña, eliminar un administrador o quitarle el rol las cierra.
- «Olvidé mi contraseña» cambiaba la clave de inmediato. Ahora la temporal solo la reemplaza al usarse.
- Recuperar contraseña y reenviar verificación responden igual exista o no la cuenta.
- Se eliminaron las consultas públicas por DNI (`/raffle-numbers/by-dni` y `/users/code/:dni`). Cada cliente ve sus
  números en Mi perfil → Tickets, con sesión.
- El cliente podía editar las notas del administrador.
- Comprobantes e imágenes de perfil: solo enlaces https.
- Las rutas públicas ya no devuelven el detalle de los errores internos.
- Límites por IP: 600 peticiones por minuto en general, 60 compras cada 10 minutos.
- Clave del webhook comparada en tiempo constante. JWT limitado a HS256.
- Dependencias: `nodemailer` 11 y versiones forzadas de `unzipper` y `uuid`. `npm audit`: 0.

No requiere migraciones ni variables nuevas.

## Pendiente de decisión

- Registrarse no prueba que el DNI sea propio. Quien registre primero un DNI sin cuenta ve sus compras.
- Las compras sin validar descuentan cupo: un registro falso con un monto alto agota un evento.
- Los tokens emitidos antes de este cambio (hasta 30 días) no se cierran al cambiar la contraseña.
