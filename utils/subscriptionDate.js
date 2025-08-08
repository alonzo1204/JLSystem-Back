function addInterval(date, interval, count=1) {
  const d = new Date(date);
  switch (interval) {
    case "week":     d.setDate(d.getDate() + 7*count); break;
    case "month":    d.setMonth(d.getMonth() + 1*count); break;
    case "quarter":  d.setMonth(d.getMonth() + 3*count); break;
    case "semester": d.setMonth(d.getMonth() + 6*count); break;
    case "year":     d.setFullYear(d.getFullYear() + 1*count); break;
    default: throw new Error("Intervalo inválido");
  }
  return d;
}
module.exports = { addInterval };
