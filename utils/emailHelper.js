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

    const transporter =
      nodemailer.createTransport({

        service: "gmail",

        auth: {
          user: process.env.MAIL_USER,
          pass: process.env.MAIL_PASS,
        },
      });

    // ============================
    // HTML tickets preview
    // ============================

    const ticketsHtml = tickets
      .map((ticket) => {

        return `
          <div style="
            background:#111;
            border-radius:18px;
            padding:18px;
            margin-bottom:16px;
            border:1px solid rgba(255,255,255,.08);
          ">

            <div style="
              font-size:18px;
              font-weight:bold;
              margin-bottom:10px;
              color:#00ff88;
            ">
              Ticket ${ticket.number}
            </div>

            <img
              src="${ticket.qrUrl}"
              alt="QR"
              style="
                width:180px;
                border-radius:14px;
                background:#fff;
                padding:8px;
              "
            />

            <div style="
              margin-top:14px;
            ">

              <a
                href="${ticket.pdfUrl}"
                target="_blank"
                style="
                  display:inline-block;
                  padding:10px 18px;
                  background:#00c853;
                  border-radius:12px;
                  color:#fff;
                  text-decoration:none;
                  font-weight:bold;
                "
              >
                Ver PDF
              </a>

            </div>

          </div>
        `;
      })
      .join("");

    // ============================
    // HTML principal
    // ============================

    const html = `
      <div style="
        background:#0f0f0f;
        padding:40px;
        font-family:Arial;
        color:#fff;
      ">

        <div style="
          max-width:720px;
          margin:auto;
          background:#1b1b1b;
          border-radius:28px;
          overflow:hidden;
          border:1px solid rgba(255,255,255,.08);
        ">

          <div style="
            padding:36px;
          ">

            <h1 style="
              color:#00ff88;
              text-align:center;
              margin-bottom:16px;
            ">
              ¡Tus entradas están listas!
            </h1>

            <p style="
              line-height:1.7;
              opacity:.9;
            ">
              Hola
              <strong>${fullName}</strong>,
              tu pago fue validado correctamente.
            </p>

            <p style="
              line-height:1.7;
              opacity:.82;
            ">
              ${customMessage || ""}
            </p>

            <div style="
              margin:28px 0;
              padding:18px;
              border-radius:18px;
              background:#151515;
            ">

              <div style="
                font-size:20px;
                font-weight:bold;
                margin-bottom:6px;
              ">
                ${eventName}
              </div>

              <div style="
                opacity:.75;
              ">
                Total de entradas:
                ${tickets.length}
              </div>

            </div>

            ${ticketsHtml}

            <div style="
              margin-top:30px;
              opacity:.65;
              font-size:14px;
              text-align:center;
            ">
              JLvozpasala · Ninja Racing Club 🥷💚
            </div>

          </div>

        </div>

      </div>
    `;

    // ============================
    // Adjuntos PDF
    // ============================


    // ============================
    // Send mail
    // ============================

    await transporter.sendMail({

      from: process.env.EMAIL_USER,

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