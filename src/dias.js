// Días en que se puede dejar nota: martes y viernes que no sean feriado ni
// inhábiles judiciales (regla del estudio), con la fecha de Buenos Aires. Si ese
// día no se puede, la nota pasa al martes o viernes hábil siguiente.
//
// Se conocen de antemano: los feriados nacionales de fecha fija (ley 27.399),
// Carnaval, Viernes Santo, la feria de enero (Reglamento para la Justicia
// Nacional, art. 2) y el 16 de noviembre (ley 26.674). Los feriados
// trasladables se corren a un lunes, así que normalmente no afectan.
//
// NO se conocen hasta que se publican: la feria de invierno, los asuetos que
// dispone la Corte (por ejemplo, 24 y 31 de diciembre), y un feriado de fin de
// semana que se pase a viernes. Se agregan acá o en la variable de entorno
// DIAS_INHABILES, como fechas o rangos: "2027-12-24,2027-07-19/2027-07-30".

const INHABILES_PUBLICADOS = [];

const FIJOS = {
  "01-01": "Año Nuevo",
  "03-24": "Día de la Memoria",
  "04-02": "Día del Veterano",
  "05-01": "Día del Trabajador",
  "05-25": "25 de Mayo",
  "06-20": "Día de la Bandera",
  "07-09": "9 de Julio",
  "11-16": "Día del Trabajador Judicial",
  "12-08": "Inmaculada Concepción",
  "12-25": "Navidad",
};

/** Fecha AAAA-MM-DD en Buenos Aires. */
export const diaBsAs = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });

const sumar = (dia, n) => new Date(Date.parse(`${dia}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Domingo de Pascua (calendario gregoriano, algoritmo de Meeus). */
export function pascua(anio) {
  const a = anio % 19;
  const b = Math.floor(anio / 100);
  const c = anio % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const x = h + l - 7 * m + 114;
  return `${anio}-${String(Math.floor(x / 31)).padStart(2, "0")}-${String((x % 31) + 1).padStart(2, "0")}`;
}

function rangos(texto) {
  return texto
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      if (!/^\d{4}-\d{2}-\d{2}(\/\d{4}-\d{2}-\d{2})?$/.test(s)) throw new Error(`DIAS_INHABILES tiene un valor inválido: "${s}". Usá AAAA-MM-DD o AAAA-MM-DD/AAAA-MM-DD.`);
      const [desde, hasta = desde] = s.split("/");
      return { desde, hasta };
    });
}

/**
 * Por qué no se puede dejar nota en ese momento, con el próximo día de nota;
 * null si es día de nota.
 */
export function motivoSinNota(t = Date.now(), extra = process.env.DIAS_INHABILES || "") {
  const cargados = [...INHABILES_PUBLICADOS, ...rangos(extra)];
  const hoy = diaBsAs(t);
  const motivo = impedimento(hoy, cargados);
  if (!motivo) return null;
  let proximo = sumar(hoy, 1);
  while (impedimento(proximo, cargados)) proximo = sumar(proximo, 1);
  const [a, m, d] = proximo.split("-");
  return `${motivo} Próximo día de nota: ${diaSemana(proximo) === 2 ? "martes" : "viernes"} ${d}/${m}/${a}.`;
}

const diaSemana = (dia) => new Date(`${dia}T12:00:00Z`).getUTCDay();

function impedimento(dia, cargados) {
  const [anio, mes] = dia.split("-");
  const fijo = dia.slice(5);

  if (![2, 5].includes(diaSemana(dia))) return "Las notas se dejan solo los martes y viernes. Hoy no es día de nota.";
  if (mes === "01") return "Hoy es inhábil (feria judicial de enero): no se deja nota.";
  if (FIJOS[fijo]) return `Hoy es feriado o inhábil (${FIJOS[fijo]}): no se deja nota.`;
  const domingo = pascua(Number(anio));
  if (dia === sumar(domingo, -2)) return "Hoy es feriado (Viernes Santo): no se deja nota.";
  if (dia === sumar(domingo, -47)) return "Hoy es feriado (Carnaval): no se deja nota.";

  if (cargados.some((r) => r.desde <= dia && dia <= r.hasta)) return "Hoy es inhábil judicial: no se deja nota.";
  // La feria de invierno cambia cada año. Si todavía no está cargada, ante la duda no se deja nota.
  const invierno = [`${anio}-07-10`, `${anio}-07-31`];
  if (dia >= invierno[0] && dia <= invierno[1] && !cargados.some((r) => r.desde < r.hasta && r.desde <= invierno[1] && r.hasta >= invierno[0])) {
    return `No están cargadas las fechas de la feria de invierno de ${anio}, y hoy podría ser inhábil: no se deja nota. Hay que agregarlas en DIAS_INHABILES.`;
  }
  return null;
}
