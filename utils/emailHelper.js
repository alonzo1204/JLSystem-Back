const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.MAIL_USER,        // tu_correo@gmail.com
    pass: process.env.MAIL_PASS,        // la App Password de 16 caracteres
  },
});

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
      <h2>¡Hola ${client.firstName} ${client.lastName}!</h2>
      <p>Tu suscripción al plan <strong>${plan.name}</strong> ha sido creada exitosamente.</p>
      
       <p style="color:#d97706; font-weight:bold;">
        ⚠ Tu suscripción se encuentra en proceso de verificación.<br/>
        Nuestro equipo validará tu comprobante de pago antes de activar el plan.
      </p>
      
      <p><b>Fecha de inicio:</b> ${new Date(subscription.startAt).toLocaleDateString()}</p>
      <p><b>Fecha de fin:</b> ${new Date(subscription.endAt).toLocaleDateString()}</p>
      ${subscription.receiptImageUrl
        ? `<p>Puedes revisar tu comprobante aquí:</p>
             <a href="${subscription.receiptImageUrl}" target="_blank">Ver comprobante</a>`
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

const sendCancellationEmail = async (client, plan, subscription) => {
  const mailOptions = {
    from: `"JL • VozPasala" <${process.env.MAIL_USER}>`,
    to: client.email,
    subject: `Tu suscripción al plan ${plan.name} ha sido cancelada 😢`,
    html: `
      <h2>Hola ${client.firstName} ${client.lastName},</h2>
      <p style="font-size: 16px;">
        Lamentamos mucho informarte que tu suscripción al plan <strong>${plan.name}</strong> ha sido cancelada.
      </p>

      <p style="color:#ef4444; font-weight:bold;">
        Nos entristece verte partir 💔. Te vamos a extrañar en nuestra comunidad.
      </p>

      ${subscription.notes
        ? `<p><b>Motivo de la cancelación:</b><br/>${subscription.notes.replace(/\n/g, "<br/>")}</p>`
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
    from: process.env.MAIL_FROM,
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
              Ticket ${ticket.number}
            </div>


            <div style="
  text-align:center;
">
            <a
              href="${ticket.pdfUrl}"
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
              <strong>${fullName}</strong>,
              tu pago fue validado correctamente.
            </p>

            <p style="
              line-height:1.8;
              opacity:.78;
              font-size:15px;
              margin-bottom:30px;
            ">
              ${customMessage || ""}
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
                ${eventName}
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


module.exports = {
  sendVerificationEmail,
  sendSubscriptionEmail,
  sendCancellationEmail,
  sendTemporaryPasswordEmail,
  sendEntryQrEmail
};