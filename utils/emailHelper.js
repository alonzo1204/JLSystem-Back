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


module.exports = { sendVerificationEmail };
