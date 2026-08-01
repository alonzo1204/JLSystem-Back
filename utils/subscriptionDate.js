// utils/subscriptionDate.js

function addMonthsPreservingEndOfMonth(date, months) {
  const result = new Date(date);

  const originalDay = result.getDate();

  /*
   * Primero nos movemos al día 1 para evitar que
   * fechas como el 31 salten al mes siguiente.
   */
  result.setDate(1);
  result.setMonth(result.getMonth() + months);

  /*
   * Último día del mes de destino.
   */
  const lastDayOfTargetMonth = new Date(
    result.getFullYear(),
    result.getMonth() + 1,
    0
  ).getDate();

  result.setDate(
    Math.min(originalDay, lastDayOfTargetMonth)
  );

  return result;
}

function addInterval(date, interval, count = 1) {
  const parsedDate = new Date(date);
  const parsedCount = Number(count);

  if (Number.isNaN(parsedDate.getTime())) {
    throw new Error("Fecha inválida");
  }

  if (
    !Number.isInteger(parsedCount) ||
    parsedCount <= 0
  ) {
    throw new Error(
      "count debe ser un entero positivo"
    );
  }

  switch (interval) {
    case "day": {
      const result = new Date(parsedDate);
      result.setDate(
        result.getDate() + parsedCount
      );
      return result;
    }

    case "week": {
      const result = new Date(parsedDate);
      result.setDate(
        result.getDate() + 7 * parsedCount
      );
      return result;
    }

    case "month":
      return addMonthsPreservingEndOfMonth(
        parsedDate,
        parsedCount
      );

    case "quarter":
      return addMonthsPreservingEndOfMonth(
        parsedDate,
        3 * parsedCount
      );

    case "semester":
      return addMonthsPreservingEndOfMonth(
        parsedDate,
        6 * parsedCount
      );

    case "year": {
      /*
       * Usamos meses para manejar correctamente:
       * 29 de febrero + 1 año.
       */
      return addMonthsPreservingEndOfMonth(
        parsedDate,
        12 * parsedCount
      );
    }

    default:
      throw new Error(
        `Intervalo inválido: ${interval}`
      );
  }
}

module.exports = {
  addInterval,
};