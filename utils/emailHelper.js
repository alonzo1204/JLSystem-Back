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


module.exports = {
  sendVerificationEmail,
  sendSubscriptionEmail,
  sendCancellationEmail,
  sendTemporaryPasswordEmail
};