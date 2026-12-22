// 22-dic-2026 · Listado de autorizaciones de Colmena: lectura, cruce, aplicación, cobro y borrador.
// Usa un PDF hecho aquí a imagen del real y órdenes DESECHABLES que borra al final. Solo jdd_dev.
//   node --import tsx scripts/verificar-lote-colmena.mjs                 (túnel abierto)
//   node --import tsx scripts/verificar-lote-colmena.mjs --leer x.pdf    (solo lee un PDF real; no toca la base)
import 'dotenv/config';
import fs from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { esListadoColmena, leerListadoColmena } from '../src/modules/prefacturas/colmena.listado.js';

export async function pdfLote(lote, filas, total) {
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica);
  const pg = doc.addPage([842, 595]);
  const t = (s, x, y) => pg.drawText(s, { x, y: 595 - y, size: 8, font: f });
  t('SEND@ GESTION COMERCIAL Y DE PREVENCION - LISTADO DE AUTORIZACIONES', 180, 30);
  t('Proveedor: N.I.T = 901203812 - jd&d consultores en', 180, 55);
  t('Fecha de generación: 22/12/2026 16:58:59', 180, 70); t('Número del Lote de Impresión: ' + lote, 390, 70); t('Hoja: 1 de 1', 640, 70);
  const X = [52, 436, 492, 545, 603, 656, 690, 770];
  ['Razón Social', 'No. Os', 'No. Aut', 'Fecha', 'Can. Eje.', 'Uni.', 'Tarifa', 'SubTotal'].forEach((s, i) => t(s, X[i], 100));
  let y = 118;
  for (const r of filas) {
    r.slice(0, 8).forEach((s, i) => t(s, X[i], y));
    t('Actividad: ' + r[8], X[0], y + 18); t('DIS: Ruth Martinez', X[1], y + 18); t('DIS Atendedor:', X[4], y + 18);
    y += 36;
  }
  t('Total', X[6], y); t(total, X[7], y);
  return Buffer.from(await doc.save());
}

if (process.argv[2] === '--leer') {
  const b = fs.readFileSync(process.argv[3]);
  console.log('¿listado de Colmena?', await esListadoColmena(b));
  console.log(JSON.stringify(await leerListadoColmena(b), null, 2));
  process.exit(0);
}
if (!/jdd_dev/.test(process.env.DATABASE_URL ?? '')) throw new Error('Solo contra jdd_dev.');
const { pool } = await import('../src/config/db.js');
const { cruzarFilas, aplicarPrefactura, prefacturaExistente } = await import('../src/modules/prefacturas/prefacturas.service.js');
const { detalleCobro, guardarValores, aprobarCobro } = await import('../src/modules/orders/cobro-orden.service.js');
const { relacionPorFacturar } = await import('../src/modules/facturacion/relacion.service.js');
const { crearBorrador } = await import('../src/modules/facturacion/borrador.service.js');

let fallos = 0;
const ok = (c, t, x) => { if (!c) fallos++; console.log((c ? 'OK   ' : 'FAIL ') + t + (c || x === undefined ? '' : ' → ' + JSON.stringify(x))); };
const LOTE = '99910015';
const ids = [];
const limpiar = async () => {
  await pool.query('DELETE FROM sst.prefacturas WHERE numero_prefactura = $1', [LOTE]);
  await pool.query("DELETE FROM sst.ordenes_servicio WHERE codigo LIKE 'ZZ-COLMENA-%'");
};
try {
  await limpiar();
  const buf = await pdfLote(LOTE, [
    ['1197416 - transportes sandona s a', '4209990001', '4054876', '27/11/2026', '2,00', 'horas', '54.000,00', '108.000,00', 'Capacitación en prevención de caída'],
    ['1211451 - el punto pandebono mj sas', '4209990002', '4082906', '11/12/2026', '2,00', 'horas', '52.000,00', '104.000,00', 'Capacitación Introducción a la seguridad vial Legal y Técnico'],
    ['1211452 - empresa por partes sas', '4209990003', '4082907', '11/12/2026', '10,00', 'horas', '52.000,00', '520.000,00', 'Capacitación'],
    ['1211453 - sin orden sas', '4209990004', '4082908', '11/12/2026', '1,00', 'horas', '52.000,00', '52.000,00', 'Capacitación'],
  ], '784.000,00');
  ok(await esListadoColmena(buf), 'se reconoce como listado de Colmena');
  const d = await leerListadoColmena(buf);
  ok(d.numero_prefactura === LOTE && d.fecha_corte === '2026-12-22' && d.cuadra && d.valor_total === 784000, 'lote, fecha y total', d);
  ok(d.filas[1].codigo_cronograma === '9990002' && d.filas[1].secuencia === '4082906' && d.filas[1].razon_social === 'EL PUNTO PANDEBONO MJ SAS'
    && d.filas[1].tarifa === 52000 && /Legal y Técnico$/.test(d.filas[1].actividad_programa), 'fila completa', d.filas[1]);

  const arl = (await pool.query("SELECT id FROM sst.arls WHERE nombre ILIKE '%colmena%'")).rows[0].id;
  const usuario = (await pool.query("SELECT id FROM sst.usuarios WHERE rol='admin' LIMIT 1")).rows[0].id;
  for (const [n, estado, horas] of [['9990001', 'PROGRAMADA', 2], ['9990002', 'FINALIZADA', 2], ['9990003', 'FINALIZADA', 80]]) {
    ids.push((await pool.query(
      "INSERT INTO sst.ordenes_servicio (codigo, arl_id, numero_orden, empresa_nombre, estado, horas_asignadas, tipo_actividad) VALUES ($1,$2,$3,'ZZ COLMENA',$4::sst.estado_orden,$5,'Capacitación') RETURNING id",
      ['ZZ-COLMENA-' + n, arl, n, estado, horas])).rows[0].id);
  }
  const c = await cruzarFilas(d.filas, LOTE, undefined, 'COLMENA');
  ok(JSON.stringify(c.map((f) => f.resultado)) === JSON.stringify(['no_finalizada', 'encontrada', 'valor_distinto', 'no_encontrada']),
    'cruce: sin finalizar · encontrada · horas distintas · no existe', c.map((f) => f.resultado));
  ok(c.filter((f) => f.marcada_por_defecto).length === 1, 'solo se marca sola la encontrada');
  const antes = await detalleCobro(ids[1]);
  ok(antes.precio_sugerido.origen === 'POR_DEFECTO', 'sin lote, Cobro propone el valor por defecto');

  const r = await aplicarPrefactura({ datos: d, filasMarcadas: d.filas.slice(0, 2), nombreArchivo: 'x.pdf', usuarioId: usuario });
  ok(r.aplicadas.length === 1 && r.omitidas.length === 1, 'aplica la finalizada y omite la programada', r);
  ok((await prefacturaExistente(LOTE, 'COLMENA'))?.id === r.prefacturaId, 'queda registrada como cargada');
  const choque = await prefacturaExistente(LOTE, 'BOLIVAR').then(() => null, (e) => e.message);
  ok(/otra ARL/.test(choque ?? ''), 'un número igual de Bolívar se rechaza');
  const cobro = await detalleCobro(ids[1]);
  ok(cobro.precio_sugerido?.valor === 52000 && cobro.precio_sugerido.origen === 'PREFACTURA', 'Cobro propone 52.000, no 71.457', cobro.precio_sugerido);
  await guardarValores(ids[1], { valor_hora: 52000, gastos: {} }, usuario);
  const ap = await aprobarCobro(ids[1], {}, usuario);
  ok(ap.total === 104000 && ap.prefactura.cuadra, 'visto bueno por 104.000 y cuadra con el lote');

  const rel = await relacionPorFacturar({});
  const col = rel.pagadores.find((x) => x.arl_id === arl);
  const linea = col.grupos[0].lineas.find((l) => l.orden_id === ids[1]);
  ok(linea?.facturable && linea.numero_autorizacion === '4082906', 'lista para facturar en Colmena, con su autorización', linea);
  const enBolivar = rel.pagadores.filter((x) => x.modo === 'PREFACTURA').flatMap((x) => x.grupos).flatMap((g) => g.lineas).some((l) => ids.includes(l.orden_id));
  ok(!enBolivar, 'no aparece como prefactura de Bolívar', rel.pagadores.filter((x) => x.modo === 'PREFACTURA').map((x) => [x.arl_nombre, x.arl_id === arl, x.grupos.filter((g) => g.lineas.some((l) => ids.includes(l.orden_id))).map((g) => [g.clave, g.lineas.map((l) => l.codigo)])]));
  const cx = await pool.connect();
  try {
    await cx.query('BEGIN');
    const doc = await crearBorrador({ arlId: arl, ordenIds: [ids[1]], usuarioId: usuario }, cx);
    ok(Number(doc.totales.subtotal) === 104000 && /OS 9990002 AUT 4082906/.test(doc.items[0].descripcion), 'borrador por 104.000 con OS y AUT', [doc.totales, doc.items?.[0]?.descripcion]);
    console.log('     ' + doc.items[0].descripcion);
  } finally { await cx.query('ROLLBACK'); cx.release(); }
} finally {
  await limpiar();
  const q = (await pool.query("SELECT (SELECT count(*) FROM sst.ordenes_servicio WHERE codigo LIKE 'ZZ-COLMENA-%') + (SELECT count(*) FROM sst.prefacturas WHERE numero_prefactura=$1) n", [LOTE])).rows[0].n;
  ok(Number(q) === 0, 'no quedó nada de la prueba');
  await pool.end();
}
process.exit(fallos ? 1 : 0);
