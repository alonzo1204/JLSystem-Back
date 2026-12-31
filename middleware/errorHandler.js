// Errores no controlados: se registran aquí y nunca se envía el detalle
module.exports = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error("Error no controlado:", err);
  return res
    .status(status)
    .json({ message: status === 500 ? "Error interno" : "Solicitud inválida" });
};
