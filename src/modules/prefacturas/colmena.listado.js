import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { badRequest } from '../../utils/httpError.js';

/**
 * Colmena · «SEND@ GESTIÓN COMERCIAL Y DE PREVENCIÓN - LISTADO DE AUTORIZACIONES» (22-dic-2026).
 *
 * Es el equivalente de la prefactura: Colmena autoriza un LOTE («Número del Lote de Impresión») y,
 * por cada orden, da el n.º de OS, el de autorización, la cantidad ejecutada, la tarifa y el subtotal.
 *
 * Se lee SIN inteligencia artificial, como el reporte de Sura. Se agrupa el texto por renglón y se
 * reconoce cada fila por la forma de sus columnas, no por coordenadas fijas.
 *
 * ⚠️ El «No. Os» trae 10 dígitos y el PDF de la orden 7: el listado antepone «420»
 * (4202387075 es la orden 2387075; comprobado en producción con dos órdenes el 22-dic-2026).
 */

/** Marca de los lotes de Colmena en `sst.prefacturas` (no hay columna de ARL). */
export const DESCRIPCION_LOTE_COLMENA = 'Listado de autorizaciones de Colmena';

const SALTO_PAGINA = 10000;
const TOLERANCIA_RENGLON = 3;

/** «54.000,00» → 54000 (formato colombiano: punto de miles, coma decimal). */
const importe = (t) => {
  const n = Number(String(t ?? '').replace(/[^0-9.,-]/g, '').replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

export const ordenDeColmena = (os) => /^420(\d{7})$/.exec(String(os ?? ''))?.[1] ?? String(os ?? '');

/** Los renglones del PDF, de arriba abajo, con sus textos de izquierda a derecha. */
async function leerRenglones(buffer) {
  const doc = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false }).promise;
  const tokens = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const alto = page.getViewport({ scale: 1 }).height;
      for (const i of (await page.getTextContent()).items) {
        const s = ('str' in i ? i.str : '').trim();
        if (s) tokens.push({ s, x: i.transform[4], y: alto - i.transform[5] + (p - 1) * SALTO_PAGINA });
      }
    }
  } finally {
    await doc.destroy();
  }
  const renglones = [];
  for (const t of tokens.sort((a, b) => a.y - b.y)) {
    const ultimo = renglones.at(-1);
    if (ultimo && t.y - ultimo.y <= TOLERANCIA_RENGLON) ultimo.tokens.push(t);
    else renglones.push({ y: t.y, tokens: [t] });
  }
  return renglones.map((r) => r.tokens.sort((a, b) => a.x - b.x).map((t) => t.s).join(' ').replace(/\s+/g, ' '));
}

const esListado = (renglones) => {
  const texto = renglones.join(' ');
  return /LISTADO DE AUTORIZACIONES/i.test(texto) && /Lote de Impresi[oó]n/i.test(texto);
};

/** ¿El PDF es el listado de autorizaciones de Colmena? */
export async function esListadoColmena(buffer) {
  try {
    return esListado(await leerRenglones(buffer));
  } catch {
    return false;
  }
}

// No. Os · No. Aut · Fecha · Can. Eje. · Uni. · Tarifa · SubTotal, al final del renglón.
const COLUMNAS = /(\d{7,10}) (\d{5,9}) (\d{2})\/(\d{2})\/(\d{4}) ([\d.,]+) (\p{L}+\.?) \$? ?([\d.,]+) \$? ?([\d.,]+)$/u;

/**
 * Devuelve la MISMA forma que la prefactura de Bolívar para que la vista previa, el cruce y el
 * «aplicar» sirvan igual: `codigo_cronograma` lleva el n.º de la ORDEN y `secuencia` el de la
 * AUTORIZACIÓN (así una orden puede venir dos veces en un lote con autorizaciones distintas).
 */
export async function leerListadoColmena(buffer) {
  const renglones = await leerRenglones(buffer);
  const texto = renglones.join(' ');
  const lote = /Lote de Impresi[oó]n:? *(\d+)/i.exec(texto)?.[1];
  if (!lote) throw badRequest('No se pudo leer el número del lote de impresión del listado de Colmena.');
  const generado = /Fecha de generaci[oó]n:? *(\d{2})\/(\d{2})\/(\d{4})/i.exec(texto);

  const filas = [];
  let nombreSuelto = []; // la razón social puede partirse en varios renglones
  let enTabla = false;
  let valorTotal = null;
  for (const r of renglones) {
    if (/^Raz[oó]n Social/i.test(r)) { enTabla = true; nombreSuelto = []; continue; }
    if (!enTabla) continue;
    const total = /^Total:? *\$? ?([\d.,]+)$/i.exec(r);
    if (total) { valorTotal = importe(total[1]); break; }
    const m = COLUMNAS.exec(r);
    if (m) {
      const nombre = [...nombreSuelto, r.slice(0, m.index)].join(' ').replace(/\s+/g, ' ').trim();
      nombreSuelto = [];
      filas.push({
        codigo_cronograma: ordenDeColmena(m[1]),
        secuencia: m[2],
        // El número que precede al nombre es el contrato de la empresa con Colmena, no su NIT.
        nit_empresa: null,
        razon_social: nombre.replace(/^\d+ *- */, '').toUpperCase() || null,
        actividad_programa: null,
        valor_actividad: importe(m[9]),
        alimentacion: 0, alojamiento: 0, transporte: 0, material: 0, tiempo_muerto: 0,
        valor_a_facturar: importe(m[9]),
        fecha_autorizacion: `${m[5]}-${m[4]}-${m[3]}`,
        cantidad: importe(m[6]),
        tarifa: importe(m[8]),
      });
      continue;
    }
    const act = /^Actividad:? *(.*?)(?: *DIS:.*)?$/i.exec(r);
    if (act && filas.length) { filas.at(-1).actividad_programa = act[1].trim() || null; continue; }
    // Encabezados repetidos y pies de página no son parte de ningún nombre.
    if (!/^(SEND@|Proveedor:|Fecha de generaci|DIS)/i.test(r)) nombreSuelto.push(r);
  }
  if (!filas.length) throw badRequest('No se encontró ninguna orden en el listado de Colmena.');

  const sumaFilas = Math.round(filas.reduce((s, f) => s + f.valor_a_facturar, 0) * 100) / 100;
  return {
    arl: 'COLMENA',
    numero_prefactura: lote,
    plan_codigo: null,
    plan_descripcion: DESCRIPCION_LOTE_COLMENA,
    fecha_corte: generado ? `${generado[3]}-${generado[2]}-${generado[1]}` : null,
    valor_total: valorTotal ?? 0,
    nit_proveedor: null,
    filas,
    suma_filas: sumaFilas,
    // Sin total legible no se da por bueno: que lo revise una persona.
    cuadra: valorTotal != null && Math.abs(sumaFilas - valorTotal) < 1,
  };
}
