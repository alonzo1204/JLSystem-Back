const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.MAIL_USER,        // tu_correo@gmail.com
    pass: process.env.MAIL_PASS,        // la App Password de 16 caracteres
  },
});

// Todo dato variable de un correo pasa por aquí: nombres, eventos y notas los
// escriben usuarios
const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) => `&#${char.charCodeAt(0)};`
  );

// Solo enlaces web: evita javascript: y similares en href
const safeUrl = (value) =>
  /^https?:\/\//i.test(String(value ?? "")) ? escapeHtml(value) : "";

// El servidor trabaja en UTC: sin zona, las fechas salen corridas
const TIME_ZONE = "America/Lima";
const formatDate = (value) =>
  new Date(value).toLocaleDateString("es-PE", { timeZone: TIME_ZONE });

const sendVerificationEmail = async (email, token) => {
  const verificationLink = `${process.env.FRONTEND_URL}/verify-email?token=${token}`;
  const mailOptions = {
    from: `"JL • VozPasala" <${process.env.MAIL_USER}>`,
    to: email,
    subject: "Verifica tu cuenta en JL",
    html: `
      <h2>¡Gracias por registrarte en JL Voz Pasala!</h2>
      <p>Haz clic en el botón para verificar tu correo:</p>
      <a href="${verificationLink}" style="padding:10px 20px; background:#f26100; color:white; text-decoration:none; border-radius:4px;">Verificar correo</a>
      <p>O copia y pega este enlace: ${verificationLink}</p>
    `,
  };

  await transporter.sendMail(mailOptions);
};

const sendSubscriptionEmail = async (client, plan, subscription) => {
  const mailOptions = {
    from: `"JL • VozPasala" <${process.env.MAIL_USER}>`,
    to: client.email,
    subject: `Suscripción creada al plan: ${plan.name}`,
    html: `
      <h2>¡Hola ${escapeHtml(client.firstName)} ${escapeHtml(client.lastName)}!</h2>
      <p>Tu suscripción al plan <strong>${escapeHtml(plan.name)}</strong> ha sido creada exitosamente.</p>
      
       <p style="color:#d97706; font-weight:bold;">
        ⚠ Tu suscripción se encuentra en proceso de verificación.<br/>
        Nuestro equipo validará tu comprobante de pago antes de activar el plan.
      </p>
      
      <p><b>Fecha de inicio:</b> ${formatDate(subscription.startAt)}</p>
      <p><b>Fecha de fin:</b> ${formatDate(subscription.endAt)}</p>
      ${safeUrl(subscription.receiptImageUrl)
        ? `<p>Puedes revisar tu comprobante aquí:</p>
             <a href="${safeUrl(subscription.receiptImageUrl)}" target="_blank">Ver comprobante</a>`
        : ""
      }
      <hr />
      <p style="font-size: 13px; color: #555;">
        Revisa más detalles en tu cuenta en la sección <a href="${process.env.FRONTEND_URL}/profile">Mi Perfil</a>.
      </p>
    `,
  };

  await transporter.sendMail(mailOptions);
};

// El pago fue validado. Una renovación puede empezar más adelante.
const sendSubscriptionActivatedEmail = async (client, plan, subscription) => {
  const starts =
    new Date(subscription.startAt) > new Date()
      ? "quedó confirmada y empezará en la fecha de inicio"
      : "ya está activa";

  await transporter.sendMail({
    from: `"JL • VozPasala" <${process.env.MAIL_USER}>`,
    to: client.email,
    subject: `Validamos tu pago: ${String(plan.name).replace(/[\r\n]+/g, " ")}`,
    html: `
      <h2>¡Hola ${escapeHtml(client.firstName)} ${escapeHtml(client.lastName)}!</h2>
      <p>Validamos tu pago. Tu suscripción al plan <strong>${escapeHtml(plan.name)}</strong> ${starts}.</p>
      <p><b>Fecha de inicio:</b> ${formatDate(subscription.startAt)}</p>
      <p><b>Fecha de fin:</b> ${formatDate(subscription.endAt)}</p>
      <p>Revisa los detalles en <a href="${process.env.FRONTEND_URL}/profile">Mi Perfil</a>.</p>
    `,
  });
};

const sendCancellationEmail = async (client, plan, subscription) => {
  const mailOptions = {
    from: `"JL • VozPasala" <${process.env.MAIL_USER}>`,
    to: client.email,
    subject: `Tu suscripción al plan ${plan.name} ha sido cancelada 😢`,
    html: `
      <h2>Hola ${escapeHtml(client.firstName)} ${escapeHtml(client.lastName)},</h2>
      <p style="font-size: 16px;">
        Lamentamos mucho informarte que tu suscripción al plan <strong>${escapeHtml(plan.name)}</strong> ha sido cancelada.
      </p>

      <p style="color:#ef4444; font-weight:bold;">
        Nos entristece verte partir 💔. Te vamos a extrañar en nuestra comunidad.
      </p>

      ${subscription.notes
        ? `<p><b>Motivo de la cancelación:</b><br/>${escapeHtml(subscription.notes).replace(/\n/g, "<br/>")}</p>`
        : ""
      }

      <p>
        Sabemos que a veces las circunstancias cambian, pero recuerda que siempre tendrás las puertas abiertas para regresar cuando quieras.  
      </p>

      <hr />
      <p style="font-size: 13px; color: #555;">
        Si deseas volver a explorar nuestros planes, puedes hacerlo aquí:  
        <a href="${process.env.FRONTEND_URL}/allplans">Ver otros planes</a>
      </p>

      <p style="font-size: 13px; color: #555;">
        Gracias por haber confiado en nosotros.  
        <br/>Con cariño,  
        <br/><strong>El equipo de JL Voz Pasala</strong>
      </p>
    `,
  };

  await transporter.sendMail(mailOptions);
};

const sendTemporaryPasswordEmail = async (email, tempPassword) => {
  const html = `
    <h2>Recuperación de contraseña</h2>
    <p>Usa esta contraseña temporal para acceder:</p>
    <h3>${tempPassword}</h3>
    <p>Esta contraseña es válida por <strong>24 horas</strong>.</p>
    <p>Luego podrás cambiarla en tu perfil.</p>
  `;

  await transporter.sendMail({
    from: process.env.MAIL_FROM || `"JL • VozPasala" <${process.env.MAIL_USER}>`,
    to: email,
    subject: "Recuperación de contraseña – JL System",
    html,
  });
};

// ========================================
// Email QR entrada evento
// ========================================

// ========================================
// Email entradas QR múltiples
// ========================================

const sendEntryQrEmail = async ({
  email,
  fullName,
  eventName,
  customMessage,
  tickets = [],
}) => {

  try {

    // ======================================================
    // TRANSPORTER
    // ======================================================

    const transporter =
      nodemailer.createTransport({

        service: "gmail",

        auth: {
          user: process.env.MAIL_USER,
          pass: process.env.MAIL_PASS,
        },
      });

    // ======================================================
    // LOGO URL
    // IMPORTANTE:
    // usar /public-assets
    // NO /assets
    // ======================================================

    const logoUrl =
      "https://firebasestorage.googleapis.com/v0/b/jlvozpasala2025.firebasestorage.app/o/public%2FJL%2FlogoJL.png?alt=media&token=0d07ae73-8fd9-4797-8d0e-aa80cda657c2";

    // ======================================================
    // TICKETS HTML
    // ======================================================

    const ticketsHtml = tickets
      .map((ticket) => {

        return `
          <div style="
            background:#101010;
            border-radius:22px;
            padding:22px;
            margin-bottom:18px;
            border:1px solid rgba(255,255,255,.06);
          ">

            <div style="
              font-size:18px;
              font-weight:700;
              text-align:center;
              margin-bottom:16px;
              color:#00ff88;
            ">
              Ticket ${escapeHtml(ticket.number)}
            </div>


            <div style="
  text-align:center;
">
            <a
              href="${safeUrl(ticket.pdfUrl)}"
              target="_blank"
              style="
                display:inline-block;
                padding:12px 22px;
                background:
                  linear-gradient(
                    135deg,
                    #00c853,
                    #00ff88
                  );
                border-radius:14px;
                color:#fff;
                text-decoration:none;
                font-weight:bold;
                font-size:15px;
                box-shadow:
                  0 0 14px rgba(0,255,136,.22);
              "
            >
              Ver Ticket PDF
            </a>
          </div>
          </div>
        `;
      })
      .join("");

    // ======================================================
    // MAIN HTML
    // ======================================================

    const html = `
      <div style="
        background:#0b0b0b;
        padding:40px 20px;
        font-family:Arial,sans-serif;
        color:#ffffff;
      ">

        <div style="
          max-width:720px;
          margin:auto;
          background:
            linear-gradient(
              180deg,
              #181818 0%,
              #111111 100%
            );
          border-radius:30px;
          overflow:hidden;
          border:1px solid rgba(255,255,255,.06);
          box-shadow:
            0 20px 60px rgba(0,0,0,.45);
        ">

          <div style="
            padding:42px 34px;
          ">

            <!-- LOGO -->
            <div style="
              text-align:center;
              margin-bottom:30px;
            ">

              <img
                src="${logoUrl}"
                alt="JLvozpasala"
                style="
                  display:block;
                  margin:auto;
                  width:190px;
                  max-width:100%;
                  object-fit:contain;
                  filter:
                    drop-shadow(
                      0 0 14px rgba(0,255,136,.18)
                    );
                "
              />

            </div>

            <!-- TITLE -->
            <h1 style="
              color:#00ff88;
              text-align:center;
              margin-bottom:18px;
              font-size:32px;
            ">
              ¡Tus entradas están listas!
            </h1>

            <!-- INTRO -->
            <p style="
              line-height:1.8;
              opacity:.92;
              font-size:15px;
            ">
              Hola
              <strong>${escapeHtml(fullName)}</strong>,
              tu pago fue validado correctamente.
            </p>

            <p style="
              line-height:1.8;
              opacity:.78;
              font-size:15px;
              margin-bottom:30px;
            ">
              ${escapeHtml(customMessage).replace(/\n/g, "<br/>")}
            </p>

            <!-- EVENT -->
            <div style="
              margin-bottom:28px;
              padding:22px;
              border-radius:22px;
              background:#121212;
              border:1px solid rgba(255,255,255,.05);
            ">

              <div style="
                font-size:22px;
                font-weight:bold;
                text-align:center;
                margin-bottom:10px;
                color:#ffffff;
              ">
                ${escapeHtml(eventName)}
              </div>

              <div style="
                opacity:.7;
                font-size:14px;
                text-align:center;
              ">
                Total de entradas:
                <strong>${tickets.length}</strong>
              </div>

            </div>

            <!-- TICKETS -->
            ${ticketsHtml}

            <!-- TERMS -->
<div style="
  margin-top:36px;
  padding:24px;
  border-radius:22px;
  background:#101010;
  border:1px solid rgba(255,255,255,.05);
">

  <div style="
    font-size:17px;
    font-weight:bold;
    margin-bottom:16px;
    color:#00ff88;
      text-align:center;
  ">
    Términos, condiciones y recomendaciones
  </div>

  <div style="
    font-size:13px;
    line-height:1.9;
    opacity:.72;
    color:#ffffff;
  ">

    • Cada ticket emitido contiene un código QR único, irrepetible y validado electrónicamente por el sistema.<br><br>

    • El acceso al evento será permitido únicamente al primer escaneo válido realizado en puerta.<br><br>

    • No compartas capturas, PDFs, enlaces, códigos QR ni este correo con terceros. Cualquier filtración podría comprometer la validez de tu entrada.<br><br>

    • JLvozpasala no se responsabilizan por el uso indebido, distribución, reenvío, duplicación o compartición voluntaria de tickets por parte del usuario.<br><br>

    • Los tickets alterados, manipulados, revendidos o detectados en múltiples dispositivos podrán ser invalidados automáticamente por el sistema sin previo aviso.<br><br>

    • La organización se reserva el derecho de admisión y validación de identidad al momento del ingreso al evento.<br><br>

    • En caso de actividad sospechosa, fraude, duplicidad o intento de acceso simultáneo, el ticket podrá ser bloqueado preventiva o permanentemente.<br><br>

    • La reventa no autorizada de entradas queda estrictamente prohibida y podría generar la anulación inmediata del código QR asociado.<br><br>

    • Se recomienda conservar este correo y descargar los tickets con anticipación para evitar inconvenientes de conexión o acceso durante el ingreso al evento.<br><br>

    • El usuario es responsable de mantener la confidencialidad y seguridad de sus entradas digitales.<br><br>

    • JLvozpasala actúa como plataforma tecnológica de gestión y validación digital de entradas, por lo que el acceso final estará sujeto al cumplimiento de las normas establecidas por la organización del evento.<br><br>

    • Al utilizar este ticket, el usuario acepta automáticamente los presentes términos y condiciones de uso.

  </div>

</div>

            <!-- FOOTER -->
            <div style="
              margin-top:36px;
              text-align:center;
              opacity:.55;
              font-size:13px;
              line-height:1.8;
            ">
              JLVozPasala
            </div>

          </div>

        </div>

      </div>
    `;

    // ======================================================
    // SEND EMAIL
    // ======================================================

    await transporter.sendMail({

      from: process.env.MAIL_USER,

      to: email,

      subject:
        `Tus entradas - ${eventName}`,

      html,
    });

    return true;

  } catch (error) {

    console.error(
      "sendEntryQrEmail error:",
      error
    );

    return false;
  }
};

// ======================================================
// SEND RAFFLE TICKETS EMAIL
// ======================================================
const sendRaffleTicketsEmail = async ({
  emails = [],
  fullName,
  dni,
  eventName,
  tickets = [],
}) => {
  try {
    // ----------------------------------------
    // Normalizar correos
    // ----------------------------------------

    const to = Array.isArray(emails)
      ? emails.filter(Boolean).join(",")
      : emails;

    if (!to) {
      throw new Error("No se especificó ningún correo.");
    }

    // ----------------------------------------
    // Logo
    // ----------------------------------------

    const logoUrl =
      "https://firebasestorage.googleapis.com/v0/b/jlvozpasala2025.firebasestorage.app/o/public%2FJL%2FlogoJL.png?alt=media&token=0d07ae73-8fd9-4797-8d0e-aa80cda657c2";

    // ----------------------------------------
    // Fecha
    // ----------------------------------------

    const generatedDate =
      new Date().toLocaleString("es-PE", {
        dateStyle: "long",
        timeStyle: "short",
        timeZone: TIME_ZONE,
      });

    // ----------------------------------------
    // Tickets
    // ----------------------------------------

    const ticketsHtml = tickets
      .map(
        (ticket) => `
          <span
            style="
              display:inline-block;
              margin:6px;
              padding:10px 18px;
              border-radius:14px;
              background:linear-gradient(
                135deg,
                #00c853,
                #00ff88
              );
              color:#ffffff;
              font-size:15px;
              font-weight:bold;
              box-shadow:
                0 0 10px rgba(0,255,136,.25);
            "
          >
            ${escapeHtml(ticket)}
          </span>
      `
      )
      .join("");

    // ----------------------------------------
    // HTML
    // ----------------------------------------

    const html = `
<div
style="
background:#0b0b0b;
padding:40px 20px;
font-family:Arial,sans-serif;
color:#ffffff;
">

<div
style="
max-width:820px;
margin:auto;
background:
linear-gradient(
180deg,
#181818,
#101010
);
border-radius:28px;
overflow:hidden;
border:1px solid rgba(255,255,255,.05);
box-shadow:
0 25px 60px rgba(0,0,0,.45);
">

<div style="padding:42px;">

<div
style="
text-align:center;
margin-bottom:35px;
">

<img
src="${logoUrl}"
style="
width:190px;
max-width:100%;
"
/>

</div>

<h1
style="
text-align:center;
font-size:34px;
color:#00ff88;
margin-bottom:12px;
"
>

Tus números oficiales ya están listos

</h1>

<div
style="
text-align:center;
opacity:.75;
font-size:17px;
margin-bottom:40px;
"
>

${escapeHtml(eventName)}

</div>

<div
style="
background:#121212;
border-radius:20px;
padding:28px;
margin-bottom:28px;
border:1px solid rgba(255,255,255,.05);
">

<table
width="100%"
cellpadding="8"
style="
font-size:15px;
">

<tr>

<td
style="
color:#00ff88;
font-weight:bold;
width:180px;
"
>

Participante

</td>

<td>

${escapeHtml(fullName)}

</td>

</tr>

<tr>

<td
style="
color:#00ff88;
font-weight:bold;
"
>

DNI

</td>

<td>

${escapeHtml(dni)}

</td>

</tr>

<tr>

<td
style="
color:#00ff88;
font-weight:bold;
"
>

Correos registrados

</td>

<td>

${Array.isArray(emails)
        ? emails.map(escapeHtml).join("<br>")
        : escapeHtml(emails)}

</td>

</tr>

<tr>

<td
style="
color:#00ff88;
font-weight:bold;
"
>

Total de números

</td>

<td>

${tickets.length}

</td>

</tr>

<tr>

<td
style="
color:#00ff88;
font-weight:bold;
"
>

Fecha de generación

</td>

<td>

${generatedDate}

</td>

</tr>

</table>

</div>

<div
style="
background:#121212;
border-radius:20px;
padding:30px;
border:1px solid rgba(255,255,255,.05);
margin-bottom:28px;
">

<div
style="
font-size:22px;
font-weight:bold;
text-align:center;
margin-bottom:25px;
color:#00ff88;
">

Tus números del sorteo

</div>

<div
style="
text-align:center;
line-height:2;
">

${ticketsHtml}

</div>

</div>
  
<div
style="
background:#101010;
border-radius:20px;
padding:28px;
border:1px solid rgba(255,255,255,.05);
margin-bottom:28px;
">

<div
style="
font-size:22px;
font-weight:bold;
text-align:center;
margin-bottom:18px;
color:#00ff88;
">

Información importante

</div>

<div
style="
font-size:14px;
line-height:1.9;
opacity:.82;
">

• Estos son tus <strong>números oficiales</strong> para participar en el sorteo del evento.<br><br>

• Conserva este correo hasta la realización del sorteo.<br><br>

• Si registraste más de un correo electrónico, este mismo contenido fue enviado a todos los correos asociados a tu compra.<br><br>

• Verifica cuidadosamente que la cantidad de números recibidos coincida con la cantidad adquirida.<br><br>

• Estos números fueron generados automáticamente por el sistema y quedaron asociados de manera permanente a tu DNI.<br><br>

• Ante cualquier consulta podrás comunicarte directamente con la organización del evento.

</div>

</div>

<div
style="
margin-top:45px;
padding-top:25px;
border-top:1px solid rgba(255,255,255,.06);
text-align:center;
">

<div
style="
font-size:15px;
font-weight:bold;
margin-bottom:10px;
color:#00ff88;
">

JL Voz Pásala

</div>

<div
style="
font-size:13px;
opacity:.55;
line-height:1.8;
">

Este correo fue generado automáticamente por la plataforma
<strong>JL Voz Pásala</strong>.

<br><br>

Evento:

<strong>${escapeHtml(eventName)}</strong>

</div>

</div>

</div>

</div>

</div>
`;

    // ======================================================
    // SEND EMAIL
    // ======================================================

    await transporter.sendMail({

      from: `"JL Voz Pásala" <${process.env.MAIL_USER}>`,

      to,

      subject: `🎟️ Tus números oficiales - ${eventName}`,

      html

    });

    return true;

  }
  catch (error) {

    console.error(

      "sendRaffleTicketsEmail:",

      error

    );

    return false;

  }

};


// Bonus de suscripción concedido después de validar la compra. A diferencia de
// los demás, propaga el error: quien lo llama decide si reintentar.
const sendSubscriptionBonusEmail = async ({
  email,
  fullName,
  eventName,
  bonusTickets,
  tickets = [],
}) => {
  const siteUrl = process.env.FRONTEND_URL || "https://jlvozpasala.com";

  const numbers = tickets.length
    ? `<p>Tus números adicionales:</p>
       <p style="font-size:18px;font-weight:bold;line-height:1.8;">${tickets
         .map(escapeHtml)
         .join(" &nbsp; ")}</p>`
    : "<p>Tus números se asignarán cuando se genere el sorteo.</p>";

  await transporter.sendMail({
    from: `"JL • VozPasala" <${process.env.MAIL_USER}>`,
    to: email,
    subject: `🎁 Recibiste ${bonusTickets} ticket(s) adicionales - ${String(
      eventName
    ).replace(/[\r\n]+/g, " ")}`,
    html: `
      <h2>¡Hola, ${escapeHtml(fullName)}!</h2>
      <p>Por tu suscripción recibiste <strong>${bonusTickets} ticket(s)
      adicionales</strong> para el evento
      <strong>${escapeHtml(eventName)}</strong>.</p>
      ${numbers}
      <p>Inicia sesión y revisa todos tus tickets en
      <a href="${escapeHtml(siteUrl)}/profile?tab=tickets">Mi perfil → Tickets</a>.</p>
    `,
  });

  return true;
};

/* ---------- Motos de clientes ---------- */

const MY_VEHICLES_PATH = "/profile?tab=motos";

const sendVehicleReviewEmail = async ({ email, subject, title, body, cta }) => {
  const siteUrl = process.env.FRONTEND_URL || "https://jlvozpasala.com";

  await transporter.sendMail({
    from: `"JL • VozPasala" <${process.env.MAIL_USER}>`,
    to: email,
    subject: subject.replace(/[\r\n]+/g, " "),
    html: `
      <div style="max-width:560px;margin:0 auto;font-family:Arial,sans-serif;color:#1c1c22;line-height:1.55;">
        <h2 style="margin:0 0 16px;color:#a30309;">${title}</h2>
        ${body}
        <p style="margin:28px 0;">
          <a href="${escapeHtml(siteUrl + MY_VEHICLES_PATH)}"
             style="display:inline-block;padding:13px 24px;border-radius:8px;background:#d00a11;color:#ffffff;font-weight:bold;text-decoration:none;">${cta}</a>
        </p>
      </div>
    `,
  });

  return true;
};

const sendVehicleApprovedEmail = ({ email, firstName, vehicle }) =>
  sendVehicleReviewEmail({
    email,
    subject: `Tu ${vehicle} ya está publicada en JL`,
    title: `¡${escapeHtml(firstName)}, tu moto ya está en venta!`,
    body: `
      <p>Aprobamos tu anuncio de <strong>${escapeHtml(vehicle)}</strong> y ya se ve en la
      sección de motos seminuevas.</p>
      <p>Cuando la vendas, retira el anuncio desde tu perfil.</p>`,
    cta: "Ver mi anuncio",
  });

const sendVehicleRejectedEmail = ({ email, firstName, vehicle, reason }) =>
  sendVehicleReviewEmail({
    email,
    subject: `Tu anuncio de ${vehicle} necesita cambios`,
    title: `Hola, ${escapeHtml(firstName)}`,
    body: `
      <p>Revisamos tu anuncio de <strong>${escapeHtml(vehicle)}</strong> y por ahora no lo publicamos.</p>
      <p style="padding:14px 16px;border-left:4px solid #d00a11;background:#f6f6f8;white-space:pre-line;">${escapeHtml(reason)}</p>
      <p>Puedes corregirlo y enviarlo de nuevo desde tu perfil.</p>`,
    cta: "Corregir mi anuncio",
  });

module.exports = {
  sendVehicleApprovedEmail,
  sendVehicleRejectedEmail,
  sendSubscriptionBonusEmail,
  sendVerificationEmail,
  sendSubscriptionEmail,
  sendSubscriptionActivatedEmail,
  sendCancellationEmail,
  sendTemporaryPasswordEmail,
  sendEntryQrEmail,
  sendRaffleTicketsEmail
};