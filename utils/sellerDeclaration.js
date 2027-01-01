// Compromiso que acepta quien publica una moto. La web muestra este mismo texto
// y cada aceptación guarda una copia: si lo cambias, cambia también la versión.
const SELLER_DECLARATION = Object.freeze({
  version: "2026.12.31",
  points: [
    "Soy el propietario de la moto o tengo autorización de su propietario para venderla.",
    "La moto no es robada, no tiene la placa, el motor ni la serie adulterados y no está vinculada a ningún delito.",
    "Los datos y las fotos son verdaderos y corresponden a esta moto. Informaré al comprador sobre deudas, papeletas, gravámenes, órdenes de captura, choques o fallas que conozca.",
    "JL solo ofrece el espacio para publicar. Yo respondo por la moto, por el anuncio y por la venta ante el comprador, terceros y las autoridades.",
  ],
  warning:
    "Publicar una moto robada o con datos falsos puede ser delito. JL puede retirar el anuncio, bloquear tu cuenta, denunciar el hecho y entregar tus datos a la Policía, la Fiscalía o el Poder Judicial.",
  accept: "Declaro que todo lo anterior es verdad y acepto los Términos y Condiciones de JL.",
});

const declarationText = () =>
  [...SELLER_DECLARATION.points, SELLER_DECLARATION.warning, SELLER_DECLARATION.accept].join("\n");

module.exports = { SELLER_DECLARATION, declarationText };
